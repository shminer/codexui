import { expect, it } from 'vitest'
import { LiveItemOrder } from './liveItemOrder'
import type { UiMessage } from '../types/codex'

it('keeps the first position across message types, steering and snapshot replay', () => {
  const order = new LiveItemOrder()
  for (const id of ['text', 'cmd', 'steer', 'cmd']) order.note('t', id)
  const row = (id: string): UiMessage => ({ id, text: id, role: 'assistant' })
  const live = [row('cmd'), row('text')]
  expect(order.merge('t', [row('steer')], live).map(m => m.id)).toEqual(['text', 'cmd', 'steer'])
  order.rebase('t', live)
  expect(order.merge('t', [row('cmd')], live)).toEqual(live)
})
