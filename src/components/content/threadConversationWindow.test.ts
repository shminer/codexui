import { describe, expect, it } from 'vitest'
import { buildConversationRows, filterRenderableThreadMessages, historyScrollDirection } from './threadConversationWindow'
import type { UiMessage } from '../../types/codex'

const command = (id: string, turnId = 't', status: NonNullable<UiMessage['commandExecution']>['status'] = 'completed', integration?: string): UiMessage => ({
  id, turnId, role: 'system', messageType: 'commandExecution', text: id,
  commandExecution: { command: id, status, integration, cwd: null, aggregatedOutput: '', exitCode: 0 },
})

describe('command groups', () => {
  it('only groups adjacent finished commands from a single turn and exposes errors', () => {
    const rows = buildConversationRows([command('a'), command('b', 't', 'failed'), command('c', 't', 'inProgress'),
      command('d'), command('e', 't', 'completed', 'tool'), command('f'), command('g', 'other')], new Set(), '')
    expect(rows.map(row => row.id)).toEqual(['commands:a', 'c', 'd', 'e', 'f', 'g'])
    expect(rows[0].group).toEqual({ count: 2, errors: 1 })
  })

  it('keeps child IDs stable when expanded and a search target accessible when collapsed', () => {
    const items = [command('a'), command('b'), command('c')]
    expect(buildConversationRows(items, new Set(['a']), '').map(row => row.id)).toEqual(['commands:a', 'a', 'b', 'c'])
    expect(buildConversationRows(items, new Set(), 'b').map(row => row.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('thread conversation list helpers', () => {
  it('paginates only toward the edge the reader is moving to', () => {
    expect(historyScrollDirection(400, 150, 1000, 500, 200)).toBe('earlier')
    expect(historyScrollDirection(150, 400, 1000, 500, 200)).toBe('later')
    expect(historyScrollDirection(900, 400, 900, 500, 200)).toBeNull()
    expect(historyScrollDirection(400, 400, 900, 500, 200)).toBeNull()
    expect(historyScrollDirection(400, 300, 1000, 500, 200)).toBeNull()
  })

  it('filters grouped metadata without slicing the loaded conversation', () => {
    const messages = [{ id: 'first' }, { id: 'hidden-command' }, { id: 'middle' }, { id: 'hidden-diff' }, { id: 'last' }]
    expect(filterRenderableThreadMessages(messages, new Set(['hidden-command']), new Set(['hidden-diff'])))
      .toEqual([{ id: 'first' }, { id: 'middle' }, { id: 'last' }])
    expect(messages).toHaveLength(5)
  })
})
