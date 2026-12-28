import { reactive } from 'vue'
import { answerAsyncQuestions } from '../api/codexGateway'
import type { UserInputResult } from '../types/codex'

type AsyncRequest = {
  itemId: string
  threadId: string
  turnId: string
  questions: Array<{ id: string; question: string; isOther: boolean; options: Array<{ label: string }> }>
  sending: boolean
  failed: boolean
}

// Async questions arrive on an agentMessage, without a server request ID.
export function useAsyncQuestions() {
  const pending = reactive(new Map<string, AsyncRequest[]>())

  function enqueue(threadId: string, turnId: string, itemId: string, rows: unknown[]): void {
    if (!threadId || !turnId || !itemId || !rows.length) return
    const queue = pending.get(threadId) ?? []
    if (queue.some(request => request.itemId === itemId)) return
    const questions: AsyncRequest['questions'] = []
    for (const row of rows) {
      if (!row || typeof row !== 'object' || !('title' in row) || typeof row.title !== 'string' || !row.title.trim()) return
      const options = 'options' in row && Array.isArray(row.options) ? row.options : []
      questions.push({
        id: String(questions.length + 1),
        question: row.title.trim(),
        isOther: true,
        options: options.filter(label => typeof label === 'string' && label.trim()).map(label => ({ label })),
      })
    }
    queue.push({ itemId, threadId, turnId, questions, sending: false, failed: false })
    if (queue.length === 1) pending.set(threadId, queue)
  }

  function current(threadId: string): AsyncRequest | undefined {
    return pending.get(threadId)?.[0]
  }

  function dismiss(request: AsyncRequest): void {
    const queue = pending.get(request.threadId)
    if (queue?.[0] !== request) return
    if (queue.length === 1) pending.delete(request.threadId)
    else queue.shift()
  }

  async function submit(request: AsyncRequest, result: UserInputResult): Promise<void> {
    if (request.sending || current(request.threadId) !== request) return
    const answers = request.questions.map(({ id }) => result.answers[id]?.answers[0])
    if (answers.some(answer => !answer)) return
    const text = answers.length === 1 ? answers[0] : answers.map((answer, i) => `${i + 1}. ${answer}`).join('\n')
    request.sending = true
    request.failed = false
    try {
      await answerAsyncQuestions(request.threadId, request.turnId, text)
      dismiss(request)
    } catch {
      request.failed = true
    } finally {
      request.sending = false
    }
  }

  return { pending, enqueue, current, submit, dismiss }
}
