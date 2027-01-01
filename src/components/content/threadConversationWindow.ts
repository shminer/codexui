import type { UiMessage } from '../../types/codex'

export type TimelineRow = {
  id: string
  message: UiMessage | null
  group?: { count: number; errors: number }
  nested?: boolean
}

function isFinishedCommand(message: UiMessage, searchTargetId: string): boolean {
  const command = message.commandExecution
  return message.id !== searchTargetId && message.messageType === 'commandExecution'
    && !!command && !command.integration && command.status !== 'inProgress'
}

export function buildConversationRows(messages: UiMessage[], expanded: ReadonlySet<string>, searchTargetId: string): TimelineRow[] {
  const rows: TimelineRow[] = []
  for (let i = 0; i < messages.length;) {
    const first = messages[i]
    let end = i + 1
    if (isFinishedCommand(first, searchTargetId)) {
      while (end < messages.length && messages[end].turnId === first.turnId && isFinishedCommand(messages[end], searchTargetId)) end++
    }
    const count = end - i
    if (count > 1) {
      let errors = 0
      for (let j = i; j < end; j++) {
        const command = messages[j].commandExecution!
        if (command.status !== 'completed' || command.exitCode) errors++
      }
      rows.push({ id: 'commands:' + first.id, message: first, group: { count, errors } })
    }
    if (count === 1 || expanded.has(first.id)) {
      for (let j = i; j < end; j++) rows.push({ id: messages[j].id, message: messages[j], nested: count > 1 })
    }
    i = end
  }
  return rows
}

export function historyScrollDirection(previousTop: number, top: number, height: number, viewport: number, threshold: number): 'earlier' | 'later' | null {
  if (top < previousTop && top < threshold) return 'earlier'
  if (top > previousTop && height - top - viewport < threshold) return 'later'
  return null
}

export function filterRenderableThreadMessages<T extends { id: string }>(
  messages: readonly T[],
  ...hiddenMessageIdSets: ReadonlySet<string>[]
): T[] {
  return messages.filter((message) =>
    hiddenMessageIdSets.every((hiddenMessageIds) => !hiddenMessageIds.has(message.id)),
  )
}
