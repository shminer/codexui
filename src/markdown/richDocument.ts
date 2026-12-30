import { Node, type JSONContent, type NodeViewRenderer } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { MarkdownManager } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import StarterKit from '@tiptap/starter-kit'
import { resolveRelativePath } from '../fileReferences'
import { readMath } from './math'
import { readMarkdownLink, readTable } from './tokenizers'

export function resourceUrl(target: string, cwd: string, image = false): string | null {
  const path = target.trim()
  if (!path || /[\u0000-\u001f]/u.test(path)) return null
  if (/^https?:\/\//iu.test(path) || (!image && /^(mailto:|#)/iu.test(path))) return path
  if (/^[a-z][a-z\d+.\-]*:/iu.test(path) && !/^[a-z]:[\\/]/iu.test(path)) return null
  let decoded = path
  try { decoded = decodeURIComponent(path) } catch { /* A literal % in a filename. */ }
  const absolute = resolveRelativePath(decoded, cwd)
  return `/codex-local-${image ? 'image' : 'open'}?path=${encodeURIComponent(absolute)}`
}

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
      start: src => src.search(display ? /^(?:\$\$|\\\[)/mu : /\$|\\\(/u),
      tokenize(src) {
        const match = readMath(src, display)
        if (match && (!display || /^\s*(?:\n|$)/u.test(src.slice(match.raw.length)))) {
          return { type: name, raw: match.raw, text: match.latex }
        }
      },
    },
    parseMarkdown: token => ({ type: name, attrs: { value: token.text, raw: token.raw } }),
    renderMarkdown: node => node.attrs?.raw || previewMarkdown(name, node.attrs?.value),
  })
}

const RawSource = Node.create({
  name: 'rawSource', group: 'block', atom: true,
  addAttributes: () => ({ raw: { default: '' } }),
  renderHTML: ({ node }) => ['pre', { class: 'raw-source' }, node.attrs.raw],
  renderMarkdown: node => node.attrs?.raw,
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
    mathExtension(false, preview), mathExtension(true, preview), RawSource,
    Node.create({
      name: 'mermaid', group: 'block', atom: true,
      ...(preview && { addNodeView: () => preview }),
      addAttributes: () => ({ value: { default: '' } }),
      renderHTML: ({ node }) => ['pre', node.attrs.value],
      renderMarkdown: node => previewMarkdown('mermaid', node.attrs?.value),
    }),
  ]
}

// ProseMirror retains immutable top-level nodes during unrelated edits. Reuse their
// source instead of normalizing the entire document on every save.
export function openDocument(source: string, extensions: ReturnType<typeof richExtensions>) {
  const manager = new MarkdownManager({ extensions })
  manager.instance.use({ tokenizer: { link: readMarkdownLink, table: readTable } })
  const content: JSONContent[] = []
  const originals: { raw: string; before: string }[] = []
  let before = ''
  let consumed = 0
  for (const token of manager.instance.lexer(source)) {
    if (!source.startsWith(token.raw, consumed)) throw new Error('无法准确定位 Markdown 原文')
    consumed += token.raw.length
    const raw = token.raw.replace(/\n+$/u, '')
    if (!raw.trim()) {
      before += token.raw
      continue
    }
    const language = token.type === 'code' ? token.lang?.toLowerCase() : ''
    let block: JSONContent[] | undefined
    if (token.type === 'code' && (language === 'mermaid' || language === 'math' || language === 'latex')) {
      block = [{ type: language === 'mermaid' ? 'mermaid' : 'blockMath', attrs: { value: token.text, raw } }]
    } else {
      // HTML and definitions must never be fed to Tiptap's DOM-based HTML parser.
      let literal = token.type === 'def' || token.type === 'html'
      if (raw.includes('<')) manager.instance.walkTokens([token], item => { if (item.type === 'html') literal = true })
      if (!literal) block = manager.parse(raw).content
    }
    if (block?.length !== 1) block = [{ type: 'rawSource', attrs: { raw } }]
    content.push(block[0])
    originals.push({ raw, before })
    before = token.raw.slice(raw.length)
  }
  if (consumed !== source.length) throw new Error('Markdown 原文不完整')
  const doc: JSONContent = { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
  return {
    doc,
    serializer(original: DocumentNode) {
      const rawBlocks = new WeakMap<DocumentNode, { raw: string; before: string }>()
      original.forEach((node, _, i) => { if (originals[i]) rawBlocks.set(node, originals[i]) })
      return (current: DocumentNode) => {
        if (original.eq(current)) return source
        let result = ''
        current.forEach((node, _, i) => {
          const saved = rawBlocks.get(node)
          const separator = i === 0 ? originals[0]?.before ?? '' : saved?.before || '\n\n'
          result += separator + (saved?.raw ?? manager.serialize({ type: 'doc', content: [node.toJSON()] }))
        })
        return result + before
      }
    },
  }
}
