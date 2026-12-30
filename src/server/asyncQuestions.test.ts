import { expect, it, vi } from 'vitest'
import { AsyncQuestions } from './asyncQuestions'

it('coalesces simultaneous answers and scopes resolutions to one question', async () => {
  const queue = new AsyncQuestions()
  const ask = { threadId: 't', turnId: 'r', itemId: 'a', questions: ['?'] }
  queue.observe(ask)
  queue.observe({ ...ask, itemId: 'b' })
  const send = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(null)
  const resolved = vi.fn()
  const answer = () => queue.answer('t', 'r', 'a', send, resolved)
  await expect(answer()).rejects.toThrow('offline')
  expect(queue.pending()).toHaveLength(2)
  await Promise.all([answer(), answer()])
  queue.observe(ask)
  expect(send).toHaveBeenCalledTimes(2)
  expect(resolved).toHaveBeenCalledTimes(1)
  expect(queue.pending().map(row => row.params.itemId)).toEqual(['b'])
})
