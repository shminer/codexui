import { onScopeDispose, ref } from 'vue'
import { deleteThread, getThreadGroupsPage, unarchiveThread } from '../../api/codexGateway'
import { t } from '../../composables/useUiLanguage'
import type { UiThread } from '../../types/codex'

type ArchiveAction = 'restore' | 'delete'
type RemovedListener = (threadId: string, action: ArchiveAction) => void

export async function archivedBefore(cutoff: number, stopped: () => boolean) {
  const candidates = new Map<string, string>()
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const page = await getThreadGroupsPage(cursor, 50, true)
    if (stopped()) break
    for (const group of page.groups) {
      for (const row of group.threads) {
        const time = Date.parse(row.updatedAtIso)
        if (time > 0 && time < cutoff && !row.inProgress) candidates.set(row.id, row.updatedAtIso)
      }
    }
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw new Error(t('Repeated archive cursor'))
    if (cursor) seen.add(cursor)
  } while (cursor)
  return candidates
}

export function useArchivedThreadActions(onRemoved: RemovedListener) {
  const pending = ref(new Map<string, ArchiveAction>())
  const confirmation = ref<UiThread | null>(null)
  const error = ref('')
  const removedListeners = new Set<RemovedListener>()
  let disposed = false

  function subscribeRemoved(listener: RemovedListener): () => void {
    removedListeners.add(listener)
    return () => { removedListeners.delete(listener) }
  }

  function requestDelete(thread: UiThread): void {
    if (disposed || pending.value.has(thread.id)) return
    error.value = ''
    confirmation.value = thread
  }

  function cancelDelete(): void {
    confirmation.value = null
  }

  async function run(threadId: string, action: ArchiveAction): Promise<boolean> {
    if (disposed || pending.value.has(threadId)) return false
    pending.value.set(threadId, action)
    error.value = ''
    try {
      await (action === 'restore' ? unarchiveThread(threadId) : deleteThread(threadId))
      if (disposed) return false
      if (confirmation.value?.id === threadId) confirmation.value = null
      onRemoved(threadId, action)
      for (const listener of removedListeners) listener(threadId, action)
      return true
    } catch (failure) {
      if (!disposed) error.value = failure instanceof Error ? failure.message : t(action === 'restore' ? 'Failed to restore conversation' : 'Failed to delete conversation')
    } finally {
      pending.value.delete(threadId)
    }
    return false
  }

  async function confirmDelete(): Promise<void> {
    if (confirmation.value) await run(confirmation.value.id, 'delete')
  }

  onScopeDispose(() => { disposed = true; confirmation.value = null; removedListeners.clear() })
  return { pending, confirmation, error, requestDelete, cancelDelete, confirmDelete, subscribeRemoved,
    deleteConfirmed: (threadId: string) => run(threadId, 'delete'), restore: (threadId: string) => run(threadId, 'restore') }
}

export type ArchivedThreadActions = ReturnType<typeof useArchivedThreadActions>
