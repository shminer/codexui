import { expect, it } from 'vitest'
import { readComposerMention } from './composerMention'

it('recognizes slash skill names and leaves surrounding draft text intact', () => {
  expect(readComposerMention('/', 1)?.query).toBe('')
  const text = '请用 /pony:审核 检查'
  const mention = readComposerMention(text, text.indexOf(' 检查'))!
  expect(mention.skill).toBe(true)
  expect(mention.query).toBe('pony:审核')
  expect(text.slice(0, mention.start) + text.slice(mention.end)).toBe('请用  检查')
})

it('keeps file mentions distinct and ignores URLs and nested paths', () => {
  expect(readComposerMention('@src/ui', 7)).toMatchObject({ skill: false, query: 'src/ui' })
  expect(readComposerMention('/tmp/src', 4)).toBeNull()
  for (const value of ['https://example.org/a', '/tmp/src', 'src/ui', 'a/b', '/pony ']) {
    expect(readComposerMention(value, value.length)).toBeNull()
  }
})
