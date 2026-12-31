import { describe, expect, it } from 'vitest'
import { toUiCommand } from './v2'

describe('command activity', () => {
  it('preserves the raw command and completion metadata without inventing a duration', () => {
    const item = { type: 'commandExecution', id: 'c', command: 'pwsh -c "git diff"' }
    const started = toUiCommand(item, true)?.commandExecution
    expect(started?.status).toBe('inProgress')
    expect(started?.durationMs).toBeUndefined()
    expect(toUiCommand({ ...item, exitCode: 1, durationMs: 1430, outputOffset: 30, outputTruncated: true })?.commandExecution)
      .toMatchObject({ command: item.command, status: 'completed', exitCode: 1, durationMs: 1430, outputOffset: 30, outputTruncated: true })
  })

  it('extracts a Windows filename and only text from the tool result', () => {
    const path = 'C:\\src\\person.home.index.js'
    const item = { type: 'mcpToolCall', id: 'm', server: 'desktop-commander', tool: 'read_file', arguments: { path } }
    const result = { content: [{ type: 'text', text: 'first' }, { type: 'image', data: 'ignored' }, { type: 'text', text: 'last' }] }
    expect(toUiCommand({ ...item, result })?.commandExecution).toMatchObject({
      command: path, integration: 'Desktop Commander', readFile: 'person.home.index.js', aggregatedOutput: 'first\nlast',
    })
    expect(toUiCommand({ ...item, status: 'failed', error: { message: 'missing' } })?.commandExecution)
      .toMatchObject({ status: 'failed', aggregatedOutput: 'missing' })
    expect(toUiCommand({ ...item, tool: 'other' })).toBeNull()
  })
})
