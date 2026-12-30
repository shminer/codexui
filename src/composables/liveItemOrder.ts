import type { UiMessage } from '../types/codex'

// Remember positions before text deltas are batched. Snapshots can correct a partial event stream.
export class LiveItemOrder {
  private readonly ids = new Map<string, Set<string>>()

  note(thread: string, id: string) {
    if (!id) return
    let order = this.ids.get(thread)
    if (!order) this.ids.set(thread, order = new Set())
    order.add(id)
  }

  clear(thread?: string) {
    if (thread) this.ids.delete(thread)
    else this.ids.clear()
  }

  rebase(thread: string, snapshot: UiMessage[]) {
    const ids = this.ids.get(thread)
    if (!ids?.size) return
    const anchors = snapshot.filter(row => ids.has(row.id)).map(row => row.id)
    const known = new Set(anchors)
    let index = 0
    this.ids.set(thread, new Set(Array.from(ids, id => known.has(id) ? anchors[index++] : id)))
  }

  merge(thread: string, body: UiMessage[], live: UiMessage[]): UiMessage[] {
    if (!live.length) return body
    const order = this.ids.get(thread)
    const rows = new Map([...body, ...live].map(row => [row.id, row]))
    if (!order?.size) return [...rows.values()]
    const events: UiMessage[] = []
    for (const id of order) {
      const row = rows.get(id)
      if (row) events.push(row)
    }
    let i = 0
    return Array.from(rows.values(), row => order.has(row.id) ? events[i++] : row)
  }
}
