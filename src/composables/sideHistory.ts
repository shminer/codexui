import { getCurrentScope, onScopeDispose, ref, shallowRef, type Ref } from 'vue'
import type { CollaborationModeKind, ReasoningEffort, UiMessage } from '../types/codex'
import { previewEphemeralMessage } from './ephemeralMessageWindow'

export type SideSession<Q> = {
  threadId: string
  started: number
  firstTurnIndex: number
  queue: Q[]
  model: string
  effort: ReasoningEffort | ''
  mode: CollaborationModeKind
  draft?: { text: string; imageUrls: string[]; skills: { name: string; path: string }[]; fileAttachments: { label: string; path: string; fsPath: string }[] }
}
type StoredTurn = { order: IDBValidKey[]; rows: UiMessage[] }
export type SideQueueClaim = { afterTurn?: string; draft?: SideSession<unknown>['draft'] }
const pageSize = 10

export function applyQueueEdit<Q>(
  record: { session: Pick<SideSession<Q>, 'queue' | 'draft'>; claimedAfter?: string },
  edit: (items: Q[]) => boolean,
  claim?: SideQueueClaim,
) {
  const afterTurn = claim?.afterTurn
  if (afterTurn && record.claimedAfter === afterTurn) return false
  if (!edit(record.session.queue)) return false
  if (afterTurn) record.claimedAfter = afterTurn
  if (claim?.draft) record.session.draft = claim.draft
  return true
}

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('codexui.side-history', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('sessions')
      request.result.createObjectStore('turns').createIndex('order', 'order')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
}

export function groupSideTurns(rows: UiMessage[]) {
  const groups = new Map<string, UiMessage[]>()
  for (const row of rows) {
    if (!row.turnId || row.messageType === 'worked') continue
    const group = groups.get(row.turnId) ?? []
    group.push(row)
    groups.set(row.turnId, group)
  }
  return groups
}

export function useSideHistory<Q>(mergeTurn: (saved: UiMessage[], current: UiMessage[]) => UiMessage[], queue: Ref<Q[]>) {
  let db: IDBDatabase | undefined
  let opening: Promise<IDBDatabase> | undefined
  const rows = shallowRef<UiMessage[]>([])
  const older = ref(false)
  const browsing = ref(false)
  const failed = ref(false)
  let previous = new Map<string, UiMessage[]>()
  let previousSession: SideSession<Q> | undefined
  let queueRevision = 0
  let first: IDBValidKey[] | undefined
  let last: IDBValidKey[] | undefined
  let epoch = 0
  let scope = ''
  let generation = 0
  const channel = typeof window !== 'undefined' && window.BroadcastChannel
    ? new window.BroadcastChannel('codexui.side-history') : undefined
  if (getCurrentScope()) onScopeDispose(() => {
    channel?.close()
    db?.close()
  })

  function detach() {
    scope = ''
    epoch++
    first = last = undefined
    older.value = browsing.value = failed.value = false
    rows.value = []
    previous.clear()
    previousSession = undefined
    queueRevision++
    generation = 0
  }

  async function page(direction: 'latest' | 'older' | 'newer', visible?: Set<string>) {
    if (!db || !scope) return
    const ticket = ++epoch
    const upper = direction === 'older' && first ? first : [scope, []]
    const forward = direction === 'newer' && last
    const range = IDBKeyRange.bound(forward || [scope], upper, true, true)
    const cursor = db.transaction('turns').objectStore('turns').index('order').openCursor(range, forward ? 'next' : 'prev')
    const turns: StoredTurn[] = []
    await new Promise<void>((resolve, reject) => {
      cursor.onerror = () => reject(cursor.error)
      cursor.onsuccess = () => {
        if (!cursor.result) return resolve()
        const order = cursor.result.key as IDBValidKey[]
        if (!visible?.has(String(order[3]))) turns.push(cursor.result.value)
        if (turns.length > pageSize) return resolve()
        cursor.result.continue()
      }
    })
    if (ticket !== epoch) return
    older.value = Boolean(forward) || turns.length > pageSize
    if (direction === 'older' && !turns.length) return
    const slice = turns.slice(0, pageSize)
    if (!forward) slice.reverse()
    first = slice[0]?.order
    last = slice.at(-1)?.order
    browsing.value = direction === 'older' || (direction === 'newer' && turns.length > pageSize)
    rows.value = slice.flatMap(turn => turn.rows)
  }

  async function attach(key: string): Promise<SideSession<Q> | undefined> {
    detach()
    scope = key
    const ticket = epoch
    try {
      db = await (opening ??= connect())
      if (ticket !== epoch) return
      const record = await read(db.transaction('sessions').objectStore('sessions').get(key))
      if (ticket !== epoch) return
      generation = record?.generation ?? 0
      previousSession = record?.session
      await page('latest')
      return record?.session
    } catch {
      if (scope === key) failed.value = true
    }
  }

  function save(session: SideSession<Q>, messages: UiMessage[] | undefined, indexOf: (id: string) => number | undefined) {
    if (!db || !scope || failed.value) return
    const key = scope
    const version = generation
    const turns = messages ? groupSideTurns(messages) : undefined
    const prior = previousSession
    const fresh = prior?.started !== session.started || prior.threadId !== session.threadId
    const patch = fresh ? session : {
      ...(session.model !== prior.model && { model: session.model }),
      ...(session.mode !== prior.mode && { mode: session.mode }),
      ...(session.effort !== prior.effort && { effort: session.effort }),
      ...(session.draft !== prior.draft && JSON.stringify(session.draft) !== JSON.stringify(prior.draft) && { draft: session.draft }),
    }
    previousSession = session
    const changes: Array<[string, StoredTurn]> = []
    for (const [id, group] of turns ?? []) {
      const last = previous.get(id)
      if (last?.length === group.length && last.every((row, i) => row === group[i])) continue
      const order = [key, session.started, indexOf(id) ?? group[0].turnIndex ?? Number.MAX_SAFE_INTEGER, id]
      changes.push([id, { order, rows: group.map(row => previewEphemeralMessage(row)) }])
    }
    const changed = Object.keys(patch).length > 0
    if (!changed && !changes.length) return
    const tx = db.transaction(changes.length ? ['sessions', 'turns'] : ['sessions'], 'readwrite')
    const sessions = tx.objectStore('sessions')
    const current = sessions.get(key)
    current.onsuccess = () => {
      const record = current.result
      if ((record?.generation ?? 0) !== version || record?.session?.started > session.started) return
      if (changed) {
        const next = fresh ? session : { ...record.session, ...patch }
        sessions.put(JSON.parse(JSON.stringify({ ...record, session: next, generation: version })), key)
      }
      if (!changes.length) return
      const store = tx.objectStore('turns')
      for (const [id, turn] of changes) {
        const turnKey = [key, session.threadId, id]
        const stored = store.get(turnKey)
        stored.onsuccess = () => {
          const saved: StoredTurn | undefined = stored.result
          if (saved) turn.rows = mergeTurn(saved.rows, turn.rows)
          store.put(JSON.parse(JSON.stringify(turn)), turnKey)
        }
      }
    }
    if (turns) previous = turns
    tx.onabort = () => {
      if (scope === key) { previous.clear(); failed.value = true }
    }
  }

  // Apply the same edit to the latest stored queue. Only a committed removal may start a turn.
  async function editQueue(edit: (items: Q[]) => boolean, claim?: SideQueueClaim): Promise<boolean> {
    const local = [...queue.value]
    if (!edit(local)) return false
    if (!db || !scope) {
      queue.value = local
      return true
    }
    const key = scope
    const version = generation
    const started = previousSession?.started
    const revision = ++queueRevision
    const before = queue.value
    queue.value = local
    try {
      const tx = db.transaction('sessions', 'readwrite')
      const sessions = tx.objectStore('sessions')
      const request = sessions.get(key)
      let applied = false
      request.onsuccess = () => {
        const record = request.result
        if (!record?.session || record.generation !== version || record.session.started !== started) return
        if (claim && (scope !== key || generation !== version || started !== previousSession?.started)) return
        if (!applyQueueEdit(record, edit, claim)) return
        sessions.put(JSON.parse(JSON.stringify(record)), key)
        applied = true
      }
      await committed(tx)
      if (applied) channel?.postMessage({ key, generation: version, queueChanged: true })
      const stored = request.result?.session
      if (revision === queueRevision && stored && stored.started === started) queue.value = stored.queue
      return applied
    } catch {
      if (claim && revision === queueRevision) queue.value = before
      if (scope === key) failed.value = true
      return false
    }
  }

  async function clear() {
    if (!db || !scope) throw new Error('Local history is unavailable')
    const key = scope
    const tx = db.transaction(['sessions', 'turns'], 'readwrite')
    const next = generation + 1
    tx.objectStore('sessions').put({ generation: next }, key)
    tx.objectStore('turns').delete(IDBKeyRange.bound([key], [key, []]))
    await committed(tx)
    channel?.postMessage({ key, generation: next })
    if (scope === key) reset(key, next)
  }

  function reset(key: string, version: number) {
    detach()
    scope = key
    generation = version
  }

  function onClear(listener: () => void) {
    if (channel) channel.onmessage = ({ data }) => {
      if (!scope || data.key !== scope) return
      if (data.queueChanged && db && data.generation === generation) {
        const revision = queueRevision
        const request = db.transaction('sessions').objectStore('sessions').get(scope)
        request.onsuccess = () => {
          const session = request.result?.session
          if (revision === queueRevision && session && session.started === previousSession?.started) queue.value = session.queue
        }
        return
      }
      if (data.generation <= generation) return
      reset(scope, data.generation)
      listener()
    }
  }

  return { rows, older, browsing, failed, attach, detach, save, editQueue, page, clear, onClear }
}
