export type MarkdownFile = {
  path: string
  cwd: string
  content: string
  sourceMode: boolean
  readOnly: boolean
  parentUrl: string
  rawUrl: string
  downloadUrl: string
  saveUrl: string
}

// The source editor sees the whole file. Keep metadata out of the visual parser.
export function splitMarkdown(content: string) {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = content.slice(bom.length)
  const yaml = /^---[ \t]*\r?\n(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u.exec(text)?.[0] ?? ''
  const prefix = bom + yaml
  const body = content.slice(prefix.length)
  const eol = content.match(/\r?\n/u)?.[0] ?? '\n'
  return {
    body: body.replace(/\r\n/gu, '\n'),
    merge(value: string) {
      const lineBreak = yaml && !yaml.endsWith('\n') && value ? eol : ''
      return prefix + lineBreak + value.replace(/\r?\n/gu, eol)
    },
  }
}
