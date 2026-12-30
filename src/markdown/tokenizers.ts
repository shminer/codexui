import { Tokenizer, type Tokens } from 'marked'
import { findNextMarkdownLink, parseMarkdownLinkToken } from '../fileReferences'
import { readInlineMath } from './math'

function protectPipes(line: string, tokenizer: Tokenizer, marker: string): string {
  let result = ''
  let start = 0
  for (let i = 0; i < line.length;) {
    const char = line[i]
    if (char !== '\x60' && char !== '$' && char !== '\\') {
      i++
      continue
    }
    const source = line.slice(i)
    const span = char === '\x60' ? tokenizer.codespan(source) : readInlineMath(source)
    if (span) {
      result += line.slice(start, i) + span.raw.replace(/\|/gu, marker)
      i += span.raw.length
      start = i
    } else if (char === '\x60') {
      while (line[i] === '\x60') i++
    } else {
      i += char === '\\' ? 2 : 1
    }
  }
  return result + line.slice(start)
}

// Marked splits table cells before tokenizing inline code and math.
export function readTable(this: Tokenizer, source: string): Tokens.Table | undefined {
  const table = this.rules.block.table.exec(source)?.[0]
  if (!table) return
  // Using backslash escapes here would strip the original slash from LaTeX \|.
  let marker = '\uE000'
  while (table.includes(marker)) marker += marker
  const protectedText = table.split('\n').map(line => protectPipes(line, this, marker)).join('\n')
  const firstCell = this.lexer.inlineQueue.length
  const token = Tokenizer.prototype.table.call(this, protectedText)
  if (!token || protectedText === table) return token
  token.raw = table
  for (const row of [token.header, ...token.rows]) {
    for (const cell of row) cell.text = cell.text.split(marker).join('|')
  }
  // Marked defers cell tokenization until reference definitions are available.
  for (let i = firstCell; i < this.lexer.inlineQueue.length; i++) {
    const cell = this.lexer.inlineQueue[i]
    cell.src = cell.src.split(marker).join('|')
  }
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
