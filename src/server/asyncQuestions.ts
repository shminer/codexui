type Question = { threadId: string; turnId: string; itemId: string; questions: unknown[] }
type Entry = { question: Question; sending?: Promise<unknown>; answered?: boolean }

// Only this bridge can arbitrate simultaneous submissions from different clients.
export class AsyncQuestions {
  private readonly threads = new Map<string, Map<string, Entry>>()

  clear(threadId?: string): void {
    if (threadId === undefined) this.threads.clear()
    else this.threads.delete(threadId)
  }

  observe(question: Question): void {
    const { threadId, itemId, questions } = question
    if (!itemId || !questions.length) return
    const items = this.threads.get(threadId) ?? new Map<string, Entry>()
    if (!items.has(itemId)) items.set(itemId, { question })
    this.threads.set(threadId, items)
  }

  pending() {
    return Array.from(this.threads.values()).flatMap(items => Array.from(items.values())
      .filter(entry => !entry.answered)
      .map(entry => ({ method: 'async/question', params: entry.question })))
  }

  async answer(threadId: string, turnId: string, itemId: string, send: () => Promise<unknown>, resolve: () => void) {
    const items = this.threads.get(threadId)
    const entry = items?.get(itemId)
    if (!entry || entry.question.turnId !== turnId) throw new Error('Question is no longer pending')
    if (entry.answered) return null
    if (entry.sending) return entry.sending
    try {
      entry.sending = send()
      const result = await entry.sending
      entry.answered = true
      if (this.threads.get(threadId) === items) resolve()
      return result
    } finally {
      entry.sending = undefined
    }
  }
}
