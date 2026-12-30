import { expect, it } from 'vitest'
import { splitMarkdown } from './fileContent'

it('keeps metadata, line endings and the final newline across visual edits', () => {
  const header = '\uFEFF---\r\ntitle: 文档\r\n---\r\n'
  const draft = splitMarkdown(header + '正文\r\n')
  expect(draft.body).toBe('正文\n')
  expect(draft.merge('新正文\n')).toBe(header + '新正文\r\n')
})

it('stops at the first closing delimiter even with an empty header', () => {
  expect(splitMarkdown('---\n---\n正文\n---\n').body).toBe('正文\n---\n')
})

it.each(['', '---\n正文', '正文\n---\n', '---\n---\n正文', '---\ntitle: 内容\n...', '# 标题\n\n$abc$'])('preserves %j', content => {
  const draft = splitMarkdown(content)
  expect(draft.merge(draft.body)).toBe(content)
})
