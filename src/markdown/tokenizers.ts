import { Tokenizer, type Tokens } from 'marked'
import { findNextMarkdownLink, parseMarkdownLinkToken } from '../fileReferences'

// Marked splits table cells before tokenizing inline code and math.
export function readTable(this: Tokenizer, source: string): Tokens.Table | undefined {
  const table = this.rules.block.table.exec(source)?.[0]
  if (!table) return
  const protectedText = table.replace(/(\x60+)[^\n]*?\1|\$[^$\n]+\$|\\\([^\n]*?\\\)/gu, (span) =>
    span.replace(/(?<!\\)\|/gu, '\\|'))
  const token = Tokenizer.prototype.table.call(this, protectedText)
  if (token) token.raw = table
  return token
}

export function readMarkdownLink(this: Tokenizer, source: string): Tokens.Link | Tokens.Image | undefined {
  const standard = Tokenizer.prototype.link.call(this, source)
  if (standard) return standard
  // Chat also accepts unquoted file names containing spaces and balanced parentheses.
  const image = source.startsWith('!')
  if (!source.startsWith(image ? '![' : '[')) return
  const match = findNextMarkdownLink(source, image ? 1 : 0)
  if (!match || match.start !== (image ? 1 : 0)) return
  const link = parseMarkdownLinkToken(match.token)
  if (!link) return
  const raw = source.slice(0, match.end)
  return {
    type: image ? 'image' : 'link', raw, text: link.label, href: link.target, title: null,
    tokens: [{ type: 'text', raw: link.label, text: link.label }],
  }
}
