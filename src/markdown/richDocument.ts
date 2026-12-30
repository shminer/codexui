import { Extension, Node, type JSONContent, type NodeViewRenderer } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { MarkdownManager } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import StarterKit from '@tiptap/starter-kit'
import { resourceUrl } from './resources'
import { readInlineMath, readMath } from './math'
import { readMarkdownLink, readTable } from './tokenizers'

export type PreviewType = 'inlineMath' | 'blockMath' | 'mermaid'
export function previewMarkdown(kind: PreviewType, text: string): string {
  if (kind === 'mermaid') return '```mermaid\n' + text + '\n```'
  return kind === 'blockMath' ? '$$\n' + text + '\n$$' : '$' + text + '$'
}

function mathExtension(display: boolean, preview?: NodeViewRenderer) {
  const name = display ? 'blockMath' : 'inlineMath'
  return Node.create({
    name,
    group: display ? 'block' : 'inline',
    inline: !display,
    atom: true,
    ...(preview && { addNodeView: () => preview }),
    addAttributes: () => ({ value: { default: '' }, raw: { default: '' } }),
    renderHTML: ({ node }) => [display ? 'div' : 'span', node.attrs.value],
    markdownTokenizer: {
      name, level: display ? 'block' : 'inline',
      start: src => src.search(display ? /^(?:\$\$|\\\[)/mu : /\$|\\(?:\(|\[)/u),
      tokenize(src) {
        const match = display ? readMath(src, true) : readInlineMath(src)
        if (match && (!display || /^\s*(?:\n|$)/u.test(src.slice(match.raw.length)))) {
          return { type: name, raw: match.raw, text: match.latex }
        }
      },
    },
    parseMarkdown: token => ({ type: name, attrs: { value: token.text, raw: token.raw } }),
    renderMarkdown: node => node.attrs?.raw || previewMarkdown(name, node.attrs?.value),
  })
}

const lineBreak = /^<br\s*\/?>$/iu
const RawSource = Node.create({
  name: 'rawSource', group: 'block', atom: true,
  addAttributes: () => ({ raw: { default: '' } }),
  markdownTokenName: 'html',
  parseMarkdown: token => lineBreak.test(token.raw?.trim() ?? '')
    ? { type: 'paragraph', content: [{ type: 'hardBreak' }] }
    : { type: 'rawSource', attrs: { raw: token.raw?.replace(/\n+$/u, '') } },
  renderHTML: ({ node }) => ['pre', { class: 'raw-source' }, node.attrs.raw],
  renderMarkdown: node => node.attrs?.raw,
})

const RawInline = Node.create({
  name: 'rawInline', group: 'inline', inline: true, atom: true,
  addAttributes: () => ({ raw: { default: '' } }),
  parseMarkdown: token => ({ type: 'rawInline', attrs: { raw: token.raw } }),
  renderHTML: ({ node }) => ['code', node.attrs.raw],
  renderMarkdown: node => node.attrs?.raw,
})

const SpecialFence = Extension.create({
  name: 'specialFence', priority: 1000, markdownTokenName: 'code',
  parseMarkdown(token) {
    const lang = token.lang?.toLowerCase()
    if (lang !== 'mermaid' && lang !== 'math' && lang !== 'latex') return []
    return {
      type: lang === 'mermaid' ? 'mermaid' : 'blockMath',
      attrs: { value: token.text, raw: token.raw?.trimEnd() },
    }
  },
})

const SourceIndex = Extension.create({
  name: 'sourceIndex',
  addGlobalAttributes: () => [{
    types: ['paragraph', 'heading', 'horizontalRule', 'blockquote', 'codeBlock', 'table', 'orderedList',
      'bulletList', 'taskList', 'blockMath', 'mermaid', 'rawSource'],
    attributes: { sourceIndex: { default: null, rendered: false, keepOnSplit: false } },
  }],
})

export function richExtensions(cwd: string, preview?: NodeViewRenderer) {
  return [
    StarterKit.configure({ link: false, trailingNode: false, underline: false }),
    TableKit.configure({ table: { renderWrapper: true } }),
    TaskList, TaskItem.configure({ nested: true }),
    Link.extend({
      renderHTML({ HTMLAttributes: attrs }) {
        return ['a', {
          href: resourceUrl(attrs.href, cwd), title: attrs.title || attrs.href,
          target: '_blank', rel: 'noopener noreferrer',
        }, 0]
      },
    }).configure({ autolink: false, openOnClick: false, linkOnPaste: false }),
    Image.extend({
      renderHTML({ HTMLAttributes: attrs }) {
        const src = resourceUrl(attrs.src, cwd, true)
        return src ? ['img', { ...attrs, src, loading: 'lazy' }] : ['span', attrs.alt || attrs.src]
      },
    }).configure({ inline: true }),
    mathExtension(false, preview), mathExtension(true, preview), RawSource, RawInline, SpecialFence, SourceIndex,
    Node.create({
      name: 'mermaid', group: 'block', atom: true,
      ...(preview && { addNodeView: () => preview }),
      addAttributes: () => ({ value: { default: '' } }),
      renderHTML: ({ node }) => ['pre', node.attrs.value],
      renderMarkdown: node => previewMarkdown('mermaid', node.attrs?.value),
    }),
  ]
}

export function openDocument(source: string, extensions: ReturnType<typeof richExtensions>) {
  const originals: { raw: string; before: string; count: number }[] = []
  let pending = ''
  let topLevel = true

  // Wrap the whole document once. Marked resolves references across all blocks
  // before parseMarkdown runs, including definitions following a link.
  const documentSource = Extension.create({
    // Marked tries the last registered tokenizer first.
    name: 'documentSource', priority: 1,
    markdownTokenizer: {
      name: 'documentSource', level: 'block', start: () => -1,
      tokenize(raw, _, lexer) {
        if (!topLevel) return
        topLevel = false
        return { type: 'documentSource', raw, tokens: lexer.blockTokens(raw) }
      },
    },
    parseMarkdown(document, helpers) {
      const blocks: JSONContent[] = []
      const fullText = source.replace(/\r\n?/gu, '\n')
      let offset = 0
      function append(raw: string, nodes: JSONContent[] = []) {
        const text = raw.replace(/\n+$/u, '')
        if (!text.trim()) {
          pending += raw
          return
        }
        if (!nodes.length) nodes = [{ type: 'rawSource', attrs: { raw: text } }]
        originals[blocks.length] = { raw: text, before: pending, count: nodes.length }
        for (const node of nodes) {
          blocks.push({ ...node, attrs: { ...node.attrs, sourceIndex: blocks.length } })
        }
        pending = raw.slice(text.length)
      }
      for (const token of document.tokens ?? []) {
        const raw = token.raw ?? ''
        // Marked omits duplicate definitions. Preserve any unclaimed source
        // locally without disabling the visual editor for the rest of the file.
        const start = fullText.indexOf(raw, offset)
        if (start < 0) continue
        if (start > offset) append(fullText.slice(offset, start))
        append(raw, helpers.parseChildren([token]))
        offset = start + raw.length
      }
      append(fullText.slice(offset))
      return blocks
    },
  })
  const manager = new MarkdownManager({ extensions: [...extensions, documentSource] })
  manager.instance.use({
    tokenizer: { link: readMarkdownLink, table: readTable },
    extensions: [{
      name: 'rawInline', level: 'inline',
      tokenizer(src) {
        if (!src.startsWith('<')) return
        const tag = this.lexer.options.tokenizer?.tag(src)
        if (!tag) return
        // Never send supplied HTML through Tiptap's DOM parser.
        return { type: lineBreak.test(tag.raw) ? 'br' : 'rawInline', raw: tag.raw }
      },
    }],
  })
  const doc = manager.parse(source)
  // The manager also emits empty paragraphs for trailing blank lines. They
  // are already represented by pending, including every space in those lines.
  doc.content = doc.content?.filter(node => node.attrs?.sourceIndex != null)
  if (!doc.content?.length) doc.content = [{ type: 'paragraph' }]
  return {
    doc,
    serializer(original: DocumentNode) {
      return (current: DocumentNode) => {
        if (original.eq(current)) return source
        let result = ''
        for (let i = 0; i < current.childCount; i++) {
          const node = current.child(i)
          const index = node.attrs.sourceIndex
          const saved = originals[index]
          let unchanged = saved && i + saved.count <= current.childCount
          // Mixed task/bullet lists can expand to more than one editor node.
          for (let j = 0; unchanged && j < saved.count; j++) {
            unchanged = current.child(i + j).eq(original.child(index + j))
          }
          const separator = i === 0 ? originals[0]?.before ?? '' : saved?.before || '\n\n'
          result += separator + (unchanged ? saved.raw : manager.serialize({ type: 'doc', content: [node.toJSON()] }))
          if (unchanged) i += saved.count - 1
        }
        return result + pending
      }
    },
  }
}
