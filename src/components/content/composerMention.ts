export function readComposerMention(text: string, cursor: number) {
  const token = text.slice(0, cursor).match(/(?:^|\s)(@[^\s@]*|\/[\p{L}\p{M}\p{N}_.:-]*)$/u)?.[1]
  if (!token) return null
  const skill = token.startsWith('/')
  if (skill && /[\p{L}\p{M}\p{N}_.:/-]/u.test(text[cursor] ?? '')) return null
  return { skill, start: cursor - token.length, end: cursor, query: token.slice(1) }
}
