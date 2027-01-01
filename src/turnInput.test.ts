import { describe, expect, it } from 'vitest'
import { normalizeThreadMessagesV2 } from './api/normalizers/v2'
import { buildTurnInput, readTurnSkills } from './turnInput'

describe('turn input', () => {
  const skills = [
    { name: 'check', path: 'C:\\tools (local)\\SKILL.md' },
    { name: 'check', path: '/project/check/SKILL.md' },
  ]
  it.each(['', 'continue'])('restores skills and the original request %j even without native skill blocks', text => {
    const { input } = buildTurnInput(text, [], skills)
    for (const content of [input, input.slice(0, 1)]) {
      const payload = { thread: { turns: [{ id: 'turn', items: [{ id: 'msg', type: 'userMessage', content }] }] } }
      const rows = normalizeThreadMessagesV2(payload as Parameters<typeof normalizeThreadMessagesV2>[0])
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ text, skills })
    }
  })

  it('keeps ordinary input unchanged and deduplicates local image attachments by first path', () => {
    expect(buildTurnInput('hello', [])).toEqual({ input: [{ type: 'text', text: 'hello' }], attachments: [] })
    const file = { label: 'screenshot', path: 'img.png', fsPath: '/img.png' }
    const { input, attachments } = buildTurnInput('inspect', ['/codex-local-image?path=%2Fimg.png', 'https://example.test/i'], skills, [file, file])
    expect(attachments).toEqual([file])
    expect(input[1]).toEqual({ type: 'localImage', path: '/img.png' })
    expect(input[2]).toMatchObject({ type: 'image', url: 'https://example.test/i' })
    expect(readTurnSkills(String(input[0].text))).toEqual(skills)
    expect(readTurnSkills('# User-selected skills\ninvalid')).toEqual([])
  })
})
