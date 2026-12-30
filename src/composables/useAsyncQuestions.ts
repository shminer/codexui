import { reactive } from 'vue'
import { answerAsyncQuestions } from '../api/codexGateway'
import type { UserInputResult } from '../types/codex'

type AsyncRequest = {
  itemId: string
  threadId: string
  turnId: string
  questions: Array<{ title: string; options: string[] }>
  sending: boolean
  failed: boolean
}

// Async questions arrive on an agentMessage, without a server request ID.
export function useAsyncQuestions(isTemporary: (threadId: string) => boolean) {
  const pending = reactive(new Map<string, AsyncRequest[]>())
  let receivedSnapshot = false
  const hidden = new Map<string, Set<string>>()
  const key = (thread: string, turn: string, item: string) => JSON.stringify([thread, turn, item])
  const storageKey = (threadId: string) => `codex.session.async-questions.${threadId}`

  function save(threadId: string): void {
    if (isTemporary(threadId)) return
    try {
      const queue = pending.get(threadId)
      if (!queue) window.sessionStorage.removeItem(storageKey(threadId))
      else window.sessionStorage.setItem(storageKey(threadId), JSON.stringify(
        queue.map(({ turnId, itemId, questions }) => ({ turnId, itemId, questions })),
      ))
    } catch {
      // Storage may be unavailable in private browsing.
    }
  }

  function clear(threadId: string): void {
    if (pending.delete(threadId)) save(threadId)
    for (const id of hidden.get(threadId) ?? []) {
      try { window.sessionStorage.removeItem('codex.dismissed.' + id) } catch { /* tab storage disabled */ }
    }
    hidden.delete(threadId)
  }

  function restore(threadId: string, activeTurnId: string): void {
    if (isTemporary(threadId)) return
    const open = current(threadId)
    if (open && activeTurnId && open.turnId !== activeTurnId) clear(threadId)
    if (open || receivedSnapshot) return
    try {
      const raw = window.sessionStorage.getItem(storageKey(threadId))
      if (!raw) return
      const rows = JSON.parse(raw)
      if (!activeTurnId || !Array.isArray(rows)) return window.sessionStorage.removeItem(storageKey(threadId))
      for (const row of rows) {
        if (row?.turnId === activeTurnId && typeof row.itemId === 'string' && Array.isArray(row.questions)) {
          enqueue(threadId, activeTurnId, row.itemId, row.questions, false)
        }
      }
      if (!pending.has(threadId)) window.sessionStorage.removeItem(storageKey(threadId))
    } catch {
      // Ignore invalid or unavailable tab state.
    }
  }

  function enqueue(threadId: string, turnId: string, itemId: string, rows: unknown[], persist = true): void {
    if (!threadId || !turnId || !itemId || !rows.length) return
    const id = key(threadId, turnId, itemId)
    if (hidden.get(threadId)?.has(id)) return
    try {
      if (window.sessionStorage.getItem('codex.dismissed.' + id)) {
        rememberHidden(threadId, id)
        return
      }
    } catch { /* tab storage disabled */ }
    const queue = pending.get(threadId) ?? []
    if (queue.some(request => request.itemId === itemId)) return
    const questions: AsyncRequest['questions'] = []
    for (const row of rows) {
      if (!row || typeof row !== 'object' || !('title' in row) || typeof row.title !== 'string' || !row.title.trim()) return
      const options = 'options' in row && Array.isArray(row.options) ? row.options : []
      questions.push({ title: row.title.trim(), options: options.filter(label => typeof label === 'string' && label.trim()) })
    }
    queue.push({ itemId, threadId, turnId, questions, sending: false, failed: false })
    if (queue.length === 1) pending.set(threadId, queue)
    if (persist) save(threadId)
  }

  function current(threadId: string): AsyncRequest | undefined {
    return pending.get(threadId)?.[0]
  }

  function dismiss(request: AsyncRequest): void {
    const queue = pending.get(request.threadId)
    if (queue?.[0] !== request) return
    const id = key(request.threadId, request.turnId, request.itemId)
    try { window.sessionStorage.setItem('codex.dismissed.' + id, '1') } catch { /* tab storage disabled */ }
    resolve(request.threadId, request.turnId, request.itemId)
  }

  function rememberHidden(threadId: string, id: string) {
    const items = hidden.get(threadId) ?? new Set<string>()
    items.add(id)
    hidden.set(threadId, items)
  }

  function resolve(threadId: string, turnId: string, itemId: string): void {
    if (!threadId || !turnId || !itemId) return
    rememberHidden(threadId, key(threadId, turnId, itemId))
    const queue = pending.get(threadId)
    const index = queue?.findIndex(q => q.turnId === turnId && q.itemId === itemId) ?? -1
    if (queue && index >= 0) {
      queue.splice(index, 1)
      if (!queue.length) pending.delete(threadId)
      save(threadId)
    }
  }

  function reconcile(rows: Array<Pick<AsyncRequest, 'threadId' | 'turnId' | 'itemId' | 'questions'>>): void {
    receivedSnapshot = true
    const ids = new Set(rows.map(row => key(row.threadId, row.turnId, row.itemId)))
    for (const [threadId, queue] of pending) {
      for (const q of [...queue]) {
        if (!ids.has(key(threadId, q.turnId, q.itemId))) resolve(threadId, q.turnId, q.itemId)
      }
    }
    for (const row of rows) enqueue(row.threadId, row.turnId, row.itemId, row.questions)
  }

  async function submit(request: AsyncRequest, result: UserInputResult): Promise<void> {
    if (request.sending || current(request.threadId) !== request) return
    const answers = request.questions.map((_, index) => result.answers[index + 1]?.answers[0])
    if (answers.some(answer => !answer)) return
    const text = request.questions.map(({ title }, i) => `> ${title.replace(/\n/g, '\n> ')}\n${answers[i]}`).join('\n\n')
    request.sending = true
    request.failed = false
    try {
      await answerAsyncQuestions(request.threadId, request.turnId, text, request.itemId)
      resolve(request.threadId, request.turnId, request.itemId)
    } catch {
      request.failed = true
    } finally {
      request.sending = false
    }
  }

  return { pending, enqueue, current, submit, dismiss, clear, restore, resolve, reconcile }
}
