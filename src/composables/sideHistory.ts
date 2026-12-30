import { ref, shallowRef } from 'vue'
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

export function useSideHistory<Q>() {
  let db: IDBDatabase | undefined
  let opening: Promise<IDBDatabase> | undefined
  const rows = shallowRef<UiMessage[]>([])
  const older = ref(false)
  const browsing = ref(false)
  const failed = ref(false)
  let previous = new Map<string, UiMessage[]>()
  let first: IDBValidKey[] | undefined
  let epoch = 0
  let scope = ''
  let generation = 0
  const channel = typeof window !== 'undefined' && window.BroadcastChannel
    ? new window.BroadcastChannel('codexui.side-history') : undefined

  function detach() {
    scope = ''
    epoch++
    first = undefined
    older.value = browsing.value = failed.value = false
    rows.value = []
    previous.clear()
    generation = 0
  }

  async function page(direction: 'latest' | 'older') {
    if (!db || !scope) return
    const ticket = ++epoch
    const upper = direction === 'older' && first ? first : [scope, []]
    const range = IDBKeyRange.bound([scope], upper, false, true)
    const cursor = db.transaction('turns').objectStore('turns').index('order').openCursor(range, 'prev')
    const turns: StoredTurn[] = []
    await new Promise<void>((resolve, reject) => {
      cursor.onerror = () => reject(cursor.error)
      cursor.onsuccess = () => {
        if (!cursor.result || turns.length > pageSize) return resolve()
        turns.push(cursor.result.value)
        cursor.result.continue()
      }
    })
    if (ticket !== epoch) return
    older.value = turns.length > pageSize
    const slice = turns.slice(0, pageSize).reverse()
    first = slice[0]?.order
    browsing.value = direction === 'older'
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
    if (!db || !scope || !session.threadId) return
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
        store.put(JSON.parse(JSON.stringify(turn)), [key, session.threadId, id])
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
    tx.objectStore('sessions').put({ generation: generation + 1 }, key)
    tx.objectStore('turns').delete(IDBKeyRange.bound([key], [key, []]))
    await committed(tx)
    channel?.postMessage(key)
    if (scope === key) detach()
  }

  function onClear(listener: () => void) {
    if (channel) channel.onmessage = event => { if (scope && event.data === scope) listener() }
  }

  return { rows, older, browsing, failed, attach, detach, save, page, clear, onClear }
}
