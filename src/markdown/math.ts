// The lexer has already consumed escaped openers and code spans.
export function readMath(source: string, display: boolean): { raw: string; latex: string } | undefined {
  const dollar = source.startsWith('$')
  const open = dollar ? (display ? '$$' : '$') : (display ? '\\[' : '\\(')
  if (!source.startsWith(open)) return
  if (!display && dollar && (source.startsWith('$$') || /^\$\s/u.test(source))) return
  const close = dollar ? open : (display ? '\\]' : '\\)')
  for (let i = open.length; i < source.length; i++) {
    if (!display && source[i] === '\n') return
    if (source.startsWith(close, i)) {
      // "$5 and $10" is a pair of currency amounts.
      if (!display && dollar && (/\s/u.test(source[i - 1]) || /\d/u.test(source[i + 1] ?? ''))) return
      const latex = source.slice(open.length, i).trim()
      if (!latex) return
      return { raw: source.slice(0, i + close.length), latex }
    }
    if (source[i] === '\\' && source[i + 1] !== '\n') i++
  }
}

export function readInlineMath(source: string) {
  if (source[0] !== '$' && !source.startsWith('\\(') && !source.startsWith('\\[')) return
  const display = source.startsWith('$$') || source.startsWith('\\[')
  const match = readMath(source, display)
  if (match) return { ...match, display }
}
