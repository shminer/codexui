import { Marked, type Token } from 'marked'
import { resolveResource, resourceUrl } from '../../markdown/resources'
import { readMarkdownLink, readTable } from '../../markdown/tokenizers'
import { readInlineMath, readMath } from '../../markdown/math'

const markdown = new Marked({
  gfm: true,
  tokenizer: {
    table: readTable,
    link: readMarkdownLink,
  },
  extensions: [
    {
      name: 'displayMath',
      level: 'block',
      start: (text) => text.search(/^ {0,3}(?:\$\$|\\\[)/mu),
      tokenizer(source) {
        const indent = /^ {0,3}(?=\$\$|\\\[)/u.exec(source)?.[0]
        if (indent === undefined) return
        const math = readMath(source.slice(indent.length), true)
        if (!math) return { type: 'literal', raw: source.split(/\n[ \t]*\n/u, 1)[0] }
        if (!/^[ \t]*(?:\n|$)/u.test(source.slice(indent.length + math.raw.length))) return
        return { type: 'displayMath', raw: indent + math.raw, latex: math.latex }
      },
    },
    {
      name: 'inlineMath',
      level: 'inline',
      start: (text) => text.search(/\$|\\(?:\(|\[)/u),
      tokenizer(source) {
        const math = readInlineMath(source)
        if (math) return { type: math.display ? 'displayMath' : 'inlineMath', ...math }
        // Preserve unmatched backslash delimiters while the next chunk arrives.
        if (source.startsWith('$$') || source.startsWith('\\[') || source.startsWith('\\(')) return { type: 'literal', raw: source.split('\n', 1)[0] }
      },
    },
    {
      name: 'chatReference',
      level: 'inline',
      start: (text) => text.search(/codex:\/\/threads\/|file:\/\/|["'](?:[A-Za-z]:[\\/]|~\/|\.{1,2}\/|\/)/u),
      tokenizer(source) {
        if (this.lexer.state.inLink) return
        const raw = /^(?:codex:\/\/threads\/[A-Za-z0-9-]+|file:\/\/[^\n<>"'\x60，。；：！？、[\]{}「」『』《》]+|["'](?:[A-Za-z]:[\\/]|~\/|\.{1,2}\/|\/)[^\n"']+["'])/u.exec(source)?.[0]?.replace(/[.,;:!?]+$/u, '')
        if (raw) return { type: 'chatReference', raw, text: raw }
      },
    },
  ],
})

export function parseMessageBlocks(text: string): Token[] {
  try {
    return markdown.lexer(text)
  } catch {
    return [{ type: 'literal', raw: text }]
  }
}

export function resolveChatLink(target: string, cwd: string, explicit = true) {
  const thread = target.match(/^codex:\/\/threads\/([A-Za-z0-9-]+)$/u)
  if (thread) {
    const base = typeof window === 'undefined' ? '/' : window.location.origin + window.location.pathname.replace(/\/?$/u, '/')
    const href = base + '#/thread/' + thread[1]
    return { href, title: href, label: href }
  }
  return resolveResource(target, cwd, false, explicit)
}

export function imageSource(target: string, cwd: string): string {
  return resourceUrl(target, cwd, true) ?? ''
}

export function codeFormula(block: Token): boolean {
  return block.type === 'code' && /^(?:math|latex)$/iu.test(block.lang?.trim() ?? '') && /(?:^|\n) {0,3}(?:\x60{3,}|~{3,})\s*$/u.test(block.raw)
}
