import { expect, it } from 'vitest'
import { applyQueueEdit, groupSideTurns } from './sideHistory'

it('lets only one tab dequeue after the same completed turn', () => {
  const record = { session: { queue: ['first', 'second'] } }
  const take = (items: string[]) => Boolean(items.shift())
  expect(applyQueueEdit(record, take, 'one')).toBe(true)
  expect(applyQueueEdit(record, take, 'one')).toBe(false)
  expect(record.session.queue).toEqual(['second'])
  expect(applyQueueEdit(record, take, 'two')).toBe(true)
})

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
