import { getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue'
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
const pageSize = 10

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

export function useSideHistory<Q>(mergeTurn: (saved: UiMessage[], current: UiMessage[]) => UiMessage[]) {
  let db: IDBDatabase | undefined
  let opening: Promise<IDBDatabase> | undefined
  const rows = shallowRef<UiMessage[]>([])
  const older = ref(false)
  const browsing = ref(false)
  const failed = ref(false)
  let previous = new Map<string, UiMessage[]>()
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
      await page('latest')
      return record?.session
    } catch {
      if (scope === key) failed.value = true
    }
  }

  function save(session: SideSession<Q>, messages: UiMessage[], indexOf: (id: string) => number | undefined) {
    if (!db || !scope || failed.value) return
    const key = scope
    const version = generation
    const turns = groupSideTurns(messages)
    const changes: Array<[string, StoredTurn]> = []
    for (const [id, group] of turns) {
      const last = previous.get(id)
      if (last?.length === group.length && last.every((row, i) => row === group[i])) continue
      const order = [key, session.started, indexOf(id) ?? group[0].turnIndex ?? Number.MAX_SAFE_INTEGER, id]
      changes.push([id, { order, rows: group.map(row => previewEphemeralMessage(row)) }])
    }
    const tx = db.transaction(['sessions', 'turns'], 'readwrite')
    const sessions = tx.objectStore('sessions')
    const current = sessions.get(key)
    current.onsuccess = () => {
      const record = current.result
      if ((record?.generation ?? 0) !== version || record?.session?.started > session.started) return
      sessions.put(JSON.parse(JSON.stringify({ session, generation: version })), key)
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
    previous = turns
    tx.onabort = () => {
      if (scope === key) { previous.clear(); failed.value = true }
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
      if (!scope || data.key !== scope || data.generation <= generation) return
      reset(scope, data.generation)
      listener()
    }
  }

  return { rows, older, browsing, failed, attach, detach, save, page, clear, onClear }
}
