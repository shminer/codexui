import { expect, it } from 'vitest'
import { groupSideTurns } from './sideHistory'

it('keeps per-turn positions without saving derived summaries or unconfirmed rows', () => {
  const groups = groupSideTurns([
    { id: 'a', role: 'user', text: 'first', turnId: '1' },
    { id: 'b', role: 'assistant', text: 'second', turnId: '1' },
    { id: 's', role: 'system', text: 'summary', messageType: 'worked', turnId: '1' },
    { id: 'p', role: 'user', text: 'pending' },
  ])
  expect(groups.get('1')?.map(row => row.id)).toEqual(['a', 'b'])
  expect(groups.size).toBe(1)
})
