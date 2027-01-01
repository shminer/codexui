import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildWorkspaceRootsProjectOrderState,
  collectWorkspaceRootPathsForProjectRemoval,
  filterGroupsByWorkspaceRoots,
  findAdjacentThreadId,
  removeThreadFromGroups,
  isThreadUnreadByLastRead,
  mergeMessageSnapshot,
  useDesktopState,
} from './useDesktopState'
import type { UiMessage, UiProjectGroup } from '../types/codex'
import type { WorkspaceRootsState } from '../api/codexGateway'
import { CodexApiError } from '../api/codexErrors'
import { EPHEMERAL_MESSAGE_CHARS } from './ephemeralMessageWindow'

const gatewayMocks = vi.hoisted(() => ({
  answerAsyncQuestions: vi.fn(),
  archiveThread: vi.fn(),
  clearThreadGoal: vi.fn(),
  discardSideConversationThreadInBackground: vi.fn(),
  discardSideConversationThreadOnPageHide: vi.fn(),
  forkThread: vi.fn(),
  getAccountRateLimits: vi.fn(),
  getAvailableCollaborationModes: vi.fn(),
  getAvailableModelIds: vi.fn(),
  getManualModelIds: vi.fn(),
  saveManualModelId: vi.fn(),
  getCurrentModelConfig: vi.fn(),
  getPendingServerRequests: vi.fn(),
  getSkillsList: vi.fn(),
  getThreadGoal: vi.fn(),
  getThreadDetail: vi.fn(),
  getThreadSummary: vi.fn(),
  getRecentThreadDetail: vi.fn(),
  getOlderThreadMessages: vi.fn(),
  getNewerThreadMessages: vi.fn(),
  getLatestThreadMessages: vi.fn(),
  getThreadGroupsPage: vi.fn(),
  getThreadQueueState: vi.fn(),
  getThreadTitleCache: vi.fn(),
  getWorkspaceRootsState: vi.fn(),
  generateThreadTitle: vi.fn(),
  interruptThreadTurn: vi.fn(),
  persistThreadTitle: vi.fn(),
  renameThread: vi.fn(),
  replyToServerRequest: vi.fn(),
  resumeThread: vi.fn(),
  rollbackThreadAndFiles: vi.fn(),
  supportsThreadRollback: vi.fn(),
  rollbackThread: vi.fn(),
  normalizeThreadGoal: vi.fn((value: unknown) => value),
  setCodexSpeedMode: vi.fn(),
  setThreadGoal: vi.fn(),
  mutateThreadQueue: vi.fn(),
  setWorkspaceRootsState: vi.fn(),
  startThread: vi.fn(),
  startSideConversation: vi.fn(),
  startThreadTurn: vi.fn(),
  subscribeCodexNotifications: vi.fn(),
}))

const pollingCleanups: Array<() => void> = []

vi.mock('../api/codexGateway', () => ({
  ...gatewayMocks,
  getBackgroundThreadListLimit: vi.fn(() => 100),
  pickCodexRateLimitSnapshot: vi.fn(() => null),
}))

function thread(id: string, cwd: string, options: { hasWorktree?: boolean } = {}) {
  return {
    id,
    title: id,
    projectName: cwd ? cwd.split('/').at(-1) || cwd : 'Projectless',
    cwd,
    hasWorktree: options.hasWorktree ?? false,
    createdAtIso: '2026-04-28T00:00:00.000Z',
    updatedAtIso: '2026-04-28T00:00:00.000Z',
    preview: '',
    unread: false,
    inProgress: false,
  }
}

function createStorage(initialStorage: Record<string, string>) {
  const store = new Map(Object.entries(initialStorage))
  return {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key)
    }),
  }
}

function installTestWindow(
  initialLocalStorage: Record<string, string> = {},
  initialSessionStorage: Record<string, string> = {},
) {
  vi.stubGlobal('window', {
    localStorage: createStorage(initialLocalStorage),
    sessionStorage: createStorage(initialSessionStorage),
    setTimeout: vi.fn(),
    clearTimeout: vi.fn(),
  })
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve()
  }
}

async function setupTurnLifecycleNotificationState(selectedThreadId: string, additionalThreads: ReturnType<typeof thread>[] = [], pending: unknown[] = []) {
  installTestWindow()
  let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
  gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
    notificationHandler = handler as typeof notificationHandler
    return vi.fn()
  })
  gatewayMocks.getPendingServerRequests.mockResolvedValue(pending)
  gatewayMocks.getThreadGroupsPage.mockResolvedValue({
    groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project'), ...additionalThreads] }],
    nextCursor: null,
  })

  const state = useDesktopState()
  await state.refreshAll({ includeSelectedThreadMessages: false })
  state.primeSelectedThread(selectedThreadId)
  state.startPolling()
  pollingCleanups.push(() => state.stopPolling())
  expect(notificationHandler).toBeDefined()

  return {
    state,
    emit(notification: { method: string; params?: unknown }) {
      notificationHandler!(notification)
    },
  }
}

function tokenUsageNotification(
  threadId: string,
  turnId: string,
  totalOutputTokens: number,
  lastOutputTokens: number,
) {
  const breakdown = (outputTokens: number) => ({
    totalTokens: outputTokens + 100,
    inputTokens: 100,
    cachedInputTokens: 0,
    outputTokens,
    reasoningOutputTokens: 0,
  })
  return {
    method: 'thread/tokenUsage/updated',
    params: {
      threadId,
      turnId,
      tokenUsage: {
        total: breakdown(totalOutputTokens),
        last: breakdown(lastOutputTokens),
        modelContextWindow: 200_000,
      },
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const mock of Object.values(gatewayMocks)) {
    mock.mockReset()
  }
  gatewayMocks.normalizeThreadGoal.mockImplementation((value: unknown) => value)
  gatewayMocks.getManualModelIds.mockResolvedValue([])
  gatewayMocks.resumeThread.mockResolvedValue(null)
  gatewayMocks.getThreadDetail.mockResolvedValue({
    model: '', modelProvider: '', messages: [], inProgress: false,
    activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
  })
  gatewayMocks.supportsThreadRollback.mockResolvedValue(false)
  gatewayMocks.getThreadSummary.mockResolvedValue({ inProgress: false })
  gatewayMocks.discardSideConversationThreadInBackground.mockResolvedValue(undefined)
  gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-thread-default' })
  gatewayMocks.replyToServerRequest.mockResolvedValue(undefined)
  gatewayMocks.getThreadQueueState.mockResolvedValue({})
  gatewayMocks.mutateThreadQueue.mockResolvedValue({ data: {} })
  gatewayMocks.getThreadTitleCache.mockResolvedValue({ titles: {} })
  gatewayMocks.getThreadGoal.mockResolvedValue(null)
  gatewayMocks.getRecentThreadDetail.mockResolvedValue(null)
  gatewayMocks.getLatestThreadMessages.mockResolvedValue({ messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, hasMoreNewer: false, startTurnIndex: 0, turnIndexByTurnId: {} })
  gatewayMocks.clearThreadGoal.mockResolvedValue(true)
  gatewayMocks.getWorkspaceRootsState.mockRejectedValue(new Error('no workspace roots state'))
})

afterEach(() => {
  for (const cleanup of pollingCleanups.splice(0)) {
    cleanup()
  }
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('agent questions', () => {
  it('keeps an answer from another page resolved when the item is replayed', async () => {
    const threadId = 'thread-1'
    const { state, emit } = await setupTurnLifecycleNotificationState(threadId)
    emit({ method: 'turn/started', params: { threadId, turn: { id: 'active' } } })
    const item = { type: 'agentMessage', id: 'ask', questions: [{ title: 'Color?' }] }
    const params = { threadId, turnId: 'active', item }
    emit({ method: 'item/completed', params })
    expect(state.selectedAsyncQuestion.value?.itemId).toBe('ask')
    emit({ method: 'async/question/resolved', params: { threadId, turnId: 'active', itemId: 'ask' } })
    emit({ method: 'item/completed', params })
    expect(state.selectedAsyncQuestion.value).toBeUndefined()
    expect(gatewayMocks.answerAsyncQuestions).not.toHaveBeenCalled()
  })

  it.each([false, true])('answers live async questions once in their original turn (side=%s)', async (side) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    if (side) await state.openSideConversation('thread-1')
    const threadId = side ? 'side-thread-default' : 'thread-1'
    const current = side ? state.sideAsyncQuestion : state.selectedAsyncQuestion
    const messages = side ? state.sideConversationMessages : state.messages
    const item = {
      type: 'agentMessage', id: 'ask', delivery: 'async', text: 'Pick a color and add a note',
      questions: [{ title: 'Color?', options: ['Red', 'Blue'] }, { title: 'Note?' }],
    }
    emit({ method: 'turn/started', params: { threadId, turn: { id: 'active' } } })
    const params = { threadId, turnId: 'active', item }
    emit({ method: 'item/started', params })
    expect(current.value).toBeUndefined()
    emit({ method: 'item/completed', params })
    emit({ method: 'item/completed', params })
    expect(current.value?.questions).toMatchObject(item.questions)
    expect(messages.value.some(message => message.id === item.id)).toBe(false)
    if (side) expect(window.sessionStorage.setItem).not.toHaveBeenCalled()
    const result = { answers: { 1: { answers: ['Blue'] }, 2: { answers: ['Keep it light'] } } }
    await Promise.all([state.submitAsyncQuestion(current.value!, result), state.submitAsyncQuestion(current.value!, result)])
    expect(gatewayMocks.answerAsyncQuestions).toHaveBeenCalledExactlyOnceWith(threadId, 'active', '> Color?\nBlue\n\n> Note?\nKeep it light', 'ask')
    expect(gatewayMocks.replyToServerRequest).not.toHaveBeenCalled()
    expect(current.value).toBeUndefined()
    expect(messages.value.some(message => message.id === item.id)).toBe(true)
  })

  it.each(['active', 'next'])('restores async prompts only when the original turn is live (%s)', async activeTurnId => {
    const { emit } = await setupTurnLifecycleNotificationState('thread-1')
    const threadId = 'thread-1'
    emit({ method: 'turn/started', params: { threadId, turn: { id: 'active' } } })
    const item = { type: 'agentMessage', id: 'ask', questions: [{ title: 'Note?' }] }
    emit({ method: 'item/completed', params: { threadId, turnId: 'active', item } })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId, turnIndexByTurnId: {}, hasMoreOlder: false,
    })
    const reloaded = useDesktopState()
    reloaded.primeSelectedThread(threadId)
    await reloaded.loadMessages(threadId)
    expect(reloaded.selectedAsyncQuestion.value?.itemId).toBe(activeTurnId === 'active' ? 'ask' : undefined)
    expect(gatewayMocks.answerAsyncQuestions).not.toHaveBeenCalled()
  })

  it.each(['known', 'loading', 'retry'])('keeps saved questions ahead of live arrivals during reload (%s)', async phase => {
    const threadId = 'thread-1'
    const turnId = 'active'
    const { state, emit } = await setupTurnLifecycleNotificationState(threadId, [], [
      { method: 'async/question', params: { threadId, turnId, itemId: 'first', questions: [{ title: 'First?' }] } },
    ])
    if (phase === 'known') emit({ method: 'turn/started', params: { threadId, turn: { id: turnId } } })
    if (phase === 'retry') gatewayMocks.getThreadDetail.mockRejectedValueOnce(new Error('Offline'))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: turnId, turnIndexByTurnId: {}, hasMoreOlder: false,
    })
    const loading = state.loadMessages(threadId)
    for (const id of ['second', 'first', 'second']) {
      const item = { type: 'agentMessage', id, questions: [{ title: id }] }
      emit({ method: 'item/completed', params: { threadId, turnId, item } })
    }
    if (phase === 'retry') {
      await expect(loading).rejects.toThrow('Offline')
      expect(state.selectedAsyncQuestion.value).toBeUndefined()
      await state.loadMessages(threadId, { force: true })
    } else {
      await loading
    }
    for (const id of ['first', 'second']) {
      expect(state.selectedAsyncQuestion.value?.itemId).toBe(id)
      state.dismissAsyncQuestion(state.selectedAsyncQuestion.value!)
    }
    expect(state.selectedAsyncQuestion.value).toBeUndefined()
    expect(gatewayMocks.answerAsyncQuestions).not.toHaveBeenCalled()
  })

  it('allows a retry and drops async questions on interruption without steering a later turn', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const threadId = 'thread-1'
    const item = { type: 'agentMessage', id: 'ask', questions: [{ title: 'Note?' }] }
    emit({ method: 'turn/started', params: { threadId, turn: { id: 'active' } } })
    emit({ method: 'item/completed', params: { threadId, turnId: 'active', item } })
    const request = state.selectedAsyncQuestion.value!
    gatewayMocks.answerAsyncQuestions.mockRejectedValueOnce(new Error('Network unavailable'))
    const result = { answers: { 1: { answers: ['Note'] } } }
    await state.submitAsyncQuestion(request, result)
    expect(gatewayMocks.answerAsyncQuestions).toHaveBeenCalledWith(threadId, 'active', '> Note?\nNote', 'ask')
    expect(state.selectedAsyncQuestion.value).toMatchObject({ failed: true, sending: false })
    emit({ method: 'turn/completed', params: { threadId, turn: { id: 'active', status: 'interrupted' } } })
    expect(state.selectedAsyncQuestion.value).toBeUndefined()
    emit({ method: 'turn/started', params: { threadId, turn: { id: 'next' } } })
    emit({ method: 'item/completed', params: { threadId, turnId: 'active', item } })
    await state.submitAsyncQuestion(request, result)
    expect(state.selectedAsyncQuestion.value).toBeUndefined()
    expect(gatewayMocks.answerAsyncQuestions).toHaveBeenCalledTimes(1)
  })

  it('keeps consecutive prompts separate and dismisses without sending', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const threadId = 'thread-1'
    emit({ method: 'turn/started', params: { threadId, turn: { id: 'active' } } })
    for (const id of ['first', 'second']) {
      const item = { type: 'agentMessage', id, questions: [{ title: id }] }
      emit({ method: 'item/completed', params: { threadId, turnId: 'active', item } })
    }
    expect(state.selectedAsyncQuestion.value?.itemId).toBe('first')
    state.dismissAsyncQuestion(state.selectedAsyncQuestion.value!)
    expect(state.selectedAsyncQuestion.value?.itemId).toBe('second')
    expect(gatewayMocks.answerAsyncQuestions).not.toHaveBeenCalled()
  })

  it.each(['main', 'side'])('does not send a delayed %s approval note to the next thread', async (source) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    if (source === 'side') await state.openSideConversation('thread-1')
    const threadId = source === 'side' ? state.sideConversationThreadId.value : 'thread-1'
    emit({ method: 'server/request', params: {
      id: 47, method: 'item/commandExecution/requestApproval', params: { threadId, turnId: 'turn-1', itemId: 'command' },
    } })
    let finish!: () => void
    gatewayMocks.replyToServerRequest.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const pending = state.respondToPendingServerRequest({ id: 47, result: { decision: 'decline' }, followUpMessageText: 'only for thread 1' })
    state.primeSelectedThread('thread-2')
    if (source === 'side') {
      gatewayMocks.startSideConversation.mockResolvedValueOnce({ threadId: 'side-2' })
      await state.openSideConversation('thread-2')
    }
    finish()
    await expect(pending).resolves.toBe(true)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('routes a question to its thread and sends a single reply for repeated clicks', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    emit({
      method: 'server/request',
      params: {
        id: 42, method: 'item/tool/requestUserInput',
        params: { threadId: 'thread-1', turnId: 'turn-1', questions: [{ id: 'color', question: 'Color?' }] },
      },
    })
    expect(state.selectedThreadServerRequests.value).toMatchObject([{ id: 42, method: 'item/tool/requestUserInput' }])
    const reply = { id: 42, result: { answers: { color: { answers: ['Blue'] } } } }
    gatewayMocks.replyToServerRequest.mockRejectedValueOnce(new Error('Offline'))
    await expect(state.respondToPendingServerRequest(reply)).resolves.toBe(false)
    expect(state.selectedThreadServerRequests.value[0]).toMatchObject({ failed: true, sending: false })
    gatewayMocks.replyToServerRequest.mockClear()
    const first = state.respondToPendingServerRequest(reply)
    expect(state.selectedThreadServerRequests.value[0]).toMatchObject({ failed: false, sending: true })
    const duplicate = state.respondToPendingServerRequest(reply)
    expect(await Promise.all([first, duplicate])).toEqual([true, false])
    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledTimes(1)
    expect(state.selectedThreadServerRequests.value).toEqual([])
  })
})

describe('realtime plan completion', () => {
  it('retains the final plan for an unselected thread', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1', [thread('other-thread', '/tmp/project')])
    const params = { threadId: 'other-thread', turnId: 'background-turn', itemId: 'background-plan' }
    emit({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: params.turnId } } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'Partial' } })
    emit({ method: 'item/completed', params: { ...params, item: { id: params.itemId, type: 'plan', text: 'Complete background plan' } } })
    emit({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'completed' } } })
    state.primeSelectedThread(params.threadId)
    expect(state.messages.value.find(message => message.id === params.itemId)).toMatchObject({ text: 'Complete background plan', messageType: 'plan' })
  })

  it.each([false, true])('reconciles legacy deltas without dropping the checklist (side=%s)', async side => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    if (side) await state.openSideConversation('thread-1')
    const rows = () => side ? state.sideConversationMessages.value : state.messages.value
    const params = { threadId: side ? 'side-thread-default' : 'thread-1', turnId: 'plan-turn' }
    emit({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: params.turnId } } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'legacy draft' } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'actual-plan', type: 'plan', text: 'Final proposed plan' } } })
    expect(rows().filter(message => message.messageType?.startsWith('plan')).map(message => message.id)).toEqual(['actual-plan'])
    emit({ method: 'turn/plan/updated', params: { ...params, plan: [{ step: 'Inspect code', status: 'completed' }] } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'actual-plan', type: 'plan', text: 'Final proposed plan' } } })
    expect(rows().find(message => message.id === 'plan-turn:plan')?.plan?.steps).toHaveLength(1)
    expect(rows().filter(message => message.id === 'actual-plan')).toHaveLength(1)
  })

  it.each(['completed', 'interrupted'])('does not erase streamed text when an empty final item precedes %s', async status => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const params = { threadId: 'thread-1', turnId: 'plan-turn', itemId: 'plan-item' }
    emit({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: params.turnId } } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'Streamed text' } })
    emit({ method: 'item/completed', params: { ...params, item: { id: params.itemId, type: 'plan', text: '' } } })
    emit({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status } } })
    expect(state.messages.value.find(message => message.id === params.itemId)).toMatchObject({
      text: 'Streamed text', messageType: status === 'completed' ? 'plan' : 'plan.live',
    })
  })

  it.each([false, true])('keeps a completed plan without a history refresh (side=%s)', async side => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    if (side) await state.openSideConversation('thread-1')
    const threadId = side ? 'side-thread-default' : 'thread-1'
    const params = { threadId, turnId: 'plan-turn', itemId: 'plan-item' }
    const rows = () => side ? state.sideConversationMessages.value : state.messages.value
    emit({ method: 'turn/started', params: { threadId, turn: { id: params.turnId } } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'Partial plan' } })
    expect(rows().find(message => message.id === params.itemId)?.text).toBe('Partial plan')
    emit({ method: 'item/completed', params: { ...params, item: { id: params.itemId, type: 'plan', text: '# Final plan\n\nComplete final content' } } })
    expect(rows().filter(message => message.id === params.itemId)).toEqual([
      expect.objectContaining({ text: '# Final plan\n\nComplete final content', messageType: 'plan', turnId: params.turnId }),
    ])
    gatewayMocks.getLatestThreadMessages.mockRejectedValue(new Error('History unavailable'))
    emit({ method: 'turn/completed', params: { threadId, turn: { id: params.turnId, status: 'completed' } } })
    await flushMicrotasks()
    expect(rows().find(message => message.id === params.itemId)?.text).toContain('Complete final content')
    emit({ method: 'turn/started', params: { threadId, turn: { id: 'next-turn' } } })
    expect(rows().find(message => message.id === params.itemId)?.messageType).toBe('plan')
  })

  it('shows a completed plan without deltas and keeps it through a stale snapshot', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const params = { threadId: 'thread-1', turnId: 'plan-turn' }
    emit({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: params.turnId } } })
    let finish!: (value: unknown) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const reading = state.loadMessages(params.threadId, { force: true, silent: true })
    await flushMicrotasks()
    emit({ method: 'item/completed', params: { ...params, item: { id: 'final-plan', type: 'plan', text: 'Final without deltas' } } })
    expect(state.messages.value.find(message => message.id === 'final-plan')?.messageType).toBe('plan')
    emit({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'completed' } } })
    finish({ messages: [], inProgress: false, activeTurnId: '', turnIndexByTurnId: {}, hasMoreOlder: false, subagents: [] })
    await reading
    expect(state.messages.value.find(message => message.id === 'final-plan')?.text).toBe('Final without deltas')
  })

  it.each([false, true])('retains a delta-only plan when the turn completes (side=%s)', async side => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    if (side) await state.openSideConversation('thread-1')
    const params = { threadId: side ? 'side-thread-default' : 'thread-1', turnId: 'plan-turn' }
    emit({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: params.turnId } } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'Complete streamed plan' } })
    emit({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'completed' } } })
    expect((side ? state.sideConversationMessages.value : state.messages.value).find(message => message.id === 'plan-turn:plan')).toMatchObject({ text: 'Complete streamed plan', messageType: 'plan' })
  })
})

describe('recent thread preview', () => {
  it('forgets a deleted cached thread and preserves the selected conversation', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.registerThreadSummary(thread('deleted', '/tmp/project'))
    state.registerThreadSummary(thread('current', '/tmp/project'))
    state.primeSelectedThread('current')
    state.forgetDeletedThread('deleted')
    expect(state.projectGroups.value.flatMap((group) => group.threads).map((thread) => thread.id)).toEqual(['current'])
    expect(state.selectedThreadId.value).toBe('current')
    expect(gatewayMocks.getThreadGroupsPage).not.toHaveBeenCalled()
    state.forgetDeletedThread('current')
    expect(state.selectedThreadId.value).toBe('')
  })

  it('handles deletion notifications without scheduling a full thread-list refresh', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const listRequests = gatewayMocks.getThreadGroupsPage.mock.calls.length
    vi.mocked(window.setTimeout).mockClear()
    emit({ method: 'thread/deleted', params: { threadId: 'thread-1' } })
    expect(state.selectedThreadId.value).toBe('')
    expect(state.projectGroups.value.flatMap((group) => group.threads)).toEqual([])
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(listRequests)
    expect(window.setTimeout).not.toHaveBeenCalled()
  })

  it('keeps recent and paged messages while metadata-only resume hydrates history', async () => {
    installTestWindow()
    gatewayMocks.getRecentThreadDetail.mockResolvedValueOnce({
      messages: [{ id: 'recent', role: 'user', text: 'Recent', turnId: 'turn-10', turnIndex: 0 }],
      hasMoreOlder: true, turnIndexByTurnId: { 'turn-10': 0 },
    })
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce({
      messages: [{ id: 'older', role: 'user', text: 'Earlier', turnId: 'turn-9', turnIndex: 9 }],
      hasMoreOlder: false, turnIndexByTurnId: { 'turn-9': 9 },
    })
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      model: '', modelProvider: '', messages: [], historyExcluded: true,
    })
    let finishDetail: (value: unknown) => void = () => {}
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => { finishDetail = resolve }))
    const state = useDesktopState()
    state.primeSelectedThread('metadata-preview')
    const loading = state.loadMessages('metadata-preview')
    await flushMicrotasks()
    expect(state.messages.value.map((message) => message.id)).toEqual(['recent'])
    expect(state.hasMoreOlderMessages.value).toBe(true)
    await state.loadOlderMessages('metadata-preview')
    finishDetail({
      model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [],
      messages: [{ id: 'recent', role: 'user', text: 'Recent', turnId: 'turn-10', turnIndex: 10 }],
      hasMoreOlder: true, turnIndexByTurnId: { 'turn-10': 10 },
    })
    await loading
    expect(state.messages.value.map((message) => message.id)).toEqual(['older', 'recent'])
    expect(state.hasMoreOlderMessages.value).toBe(false)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
  })

  it('waits for history hydration before sending without a duplicate resume', async () => {
    installTestWindow()
    gatewayMocks.getRecentThreadDetail.mockResolvedValue(null)
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      model: 'thread-model', modelProvider: 'codex', messages: [], historyExcluded: true,
    })
    let finishDetail: (value: unknown) => void = () => {}
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => { finishDetail = resolve }))
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('new-turn')
    const state = useDesktopState()
    state.primeSelectedThread('metadata-send')
    const loading = state.loadMessages('metadata-send')
    await flushMicrotasks()
    const sending = state.sendMessageToSelectedThread('Hello')
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
    finishDetail({ model: 'thread-model', modelProvider: 'codex', messages: [],
      inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, subagents: [], })
    await Promise.all([loading, sending])
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[3]).toBe('thread-model')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
  })

  it('switches immediately while older thread loads settle without replacing the active view', async () => {
    installTestWindow()
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
    gatewayMocks.resumeThread.mockImplementation((threadId: string) => new Promise((resolve, reject) => {
      pending.set(threadId, { resolve, reject })
    }))

    const state = useDesktopState()
    const loadingA = state.selectThread('thread-a')
    const loadingB = state.selectThread('thread-b')
    const loadingC = state.selectThread('thread-c')
    expect(state.selectedThreadId.value).toBe('thread-c')
    expect(state.isLoadingMessages.value).toBe(true)
    await flushMicrotasks()

    pending.get('thread-a')?.resolve({ model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [], messages: [{ id: 'a', role: 'user', text: 'A' }], hasMoreOlder: false, turnIndexByTurnId: {} })
    await loadingA
    expect(state.selectedThreadId.value).toBe('thread-c')
    expect(state.isLoadingMessages.value).toBe(true)
    expect(state.messages.value).toEqual([])

    pending.get('thread-b')?.reject(new Error('thread-b failed'))
    await loadingB
    expect(state.error.value).toBe('')
    expect(state.selectedLiveOverlay.value?.errorText ?? '').not.toContain('thread-b failed')

    pending.get('thread-c')?.resolve({ model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [], messages: [{ id: 'c', role: 'user', text: 'C' }], hasMoreOlder: false, turnIndexByTurnId: {} })
    await loadingC
    expect(state.messages.value.map((message) => message.id)).toEqual(['c'])
    expect(state.isLoadingMessages.value).toBe(false)

    await state.selectThread('thread-a')
    expect(state.messages.value.map((message) => message.id)).toEqual(['a'])
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(3)
    await state.selectThread('thread-b')
    expect(state.selectedLiveOverlay.value?.errorText).toContain('thread-b failed')
  })

  it('waits for the in-flight restore before sending a turn on the same thread', async () => {
    installTestWindow()
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    let finishResume: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => { finishResume = resolve }))

    const state = useDesktopState()
    const loading = state.selectThread('thread-a')
    await flushMicrotasks()
    const sending = state.sendMessageToSelectedThread('Hello')
    await flushMicrotasks()
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()

    finishResume({ model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [], messages: [], hasMoreOlder: false, turnIndexByTurnId: {} })
    await loading
    await sending
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
  })

  it('shows loading when selecting a thread that was already loading silently', async () => {
    installTestWindow()
    gatewayMocks.getRecentThreadDetail.mockResolvedValue({
      messages: [{ id: 'preview', role: 'user', text: 'Recent', turnId: 'turn-1' }],
      hasMoreOlder: false, turnIndexByTurnId: {},
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    let finishResume: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => { finishResume = resolve }))

    const state = useDesktopState()
    const silentLoad = state.loadMessages('thread-a', { silent: true })
    const selection = state.selectThread('thread-a')
    expect(state.isLoadingMessages.value).toBe(true)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
    await flushMicrotasks()
    expect(state.messages.value.map((message) => message.id)).toEqual(['preview'])
    expect(state.isLoadingMessages.value).toBe(false)

    finishResume({ model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [], messages: [{ id: 'final', role: 'user', text: 'Recent', turnId: 'turn-1' }], hasMoreOlder: false, turnIndexByTurnId: {} })
    await Promise.all([silentLoad, selection])
    expect(state.isLoadingMessages.value).toBe(false)
  })

  it('updates a live context compaction marker in place', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    emit({ method: 'item/started', params: { threadId: 'thread-1', turnId: 'turn-1', item: { id: 'compact-1', type: 'contextCompaction' } } })
    expect(state.messages.value.filter((message) => message.messageType === 'contextCompaction'))
      .toEqual([expect.objectContaining({ id: 'compact-1', text: 'Compacting context…' })])
    emit({ method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: { id: 'compact-1', type: 'contextCompaction' } } })
    expect(state.messages.value.filter((message) => message.messageType === 'contextCompaction'))
      .toEqual([expect.objectContaining({ id: 'compact-1', text: 'Context compacted' })])
  })

  it('keeps an earlier page loaded while resume is pending', async () => {
    installTestWindow()
    gatewayMocks.getRecentThreadDetail.mockResolvedValue({
      messages: [{ id: 'recent', role: 'user', text: 'Recent', turnId: 'turn-10', turnIndex: 0 }],
      hasMoreOlder: true, turnIndexByTurnId: { 'turn-10': 0 },
    })
    gatewayMocks.getOlderThreadMessages.mockResolvedValue({
      messages: [{ id: 'older', role: 'user', text: 'Earlier', turnId: 'turn-9', turnIndex: 9 }],
      hasMoreOlder: false, turnIndexByTurnId: { 'turn-9': 9 },
    })
    let finishResume: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => { finishResume = resolve }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-fast')
    const loading = state.loadMessages('thread-fast')
    await flushMicrotasks()
    await state.loadOlderMessages('thread-fast')
    finishResume({
      model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [],
      messages: [{ id: 'recent', role: 'user', text: 'Recent', turnId: 'turn-10', turnIndex: 10 }],
      hasMoreOlder: true, turnIndexByTurnId: { 'turn-10': 10 },
    })
    await loading
    expect(state.messages.value.map((message) => message.id)).toEqual(['older', 'recent'])
    expect(state.hasMoreOlderMessages.value).toBe(false)
  })

  it('uses read-only detail when another process owns the thread writer', async () => {
    installTestWindow()
    gatewayMocks.getRecentThreadDetail.mockResolvedValue({
      messages: [{ id: 'preview', role: 'user', text: 'Hello', turnId: 'turn-1' }],
      hasMoreOlder: false, turnIndexByTurnId: {},
    })
    gatewayMocks.resumeThread.mockRejectedValue(new Error('thread already has an active writer'))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [],
      messages: [{ id: 'final', role: 'assistant', text: 'Done', turnId: 'turn-1' }],
      hasMoreOlder: false, turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-fast')
    await state.loadMessages('thread-fast')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('thread-fast')
    expect(state.messages.value.map((message) => message.id)).toEqual(['final'])
  })

  it('does not block a complete resume on a late preview or overwrite it afterward', async () => {
    installTestWindow()
    let finishPreview!: (value: unknown) => void
    gatewayMocks.getRecentThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finishPreview = resolve }))
    const detail = {
      model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [],
      messages: [{ id: 'answer', role: 'assistant', text: 'complete', turnId: 't' }],
      hasMoreOlder: false, turnIndexByTurnId: { t: 0 },
    }
    gatewayMocks.resumeThread.mockResolvedValueOnce(detail)
    const state = useDesktopState()
    state.primeSelectedThread('thread-fast')
    await state.loadMessages('thread-fast')
    expect(state.messages.value[0]?.text).toBe('complete')
    finishPreview({ ...detail, messages: [{ ...detail.messages[0], text: 'older' }] })
    await flushMicrotasks()
    expect(state.messages.value[0]?.text).toBe('complete')
  })

  it('shows recent messages before resume and replaces preview markers without duplication', async () => {
    installTestWindow()
    gatewayMocks.getRecentThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'Hello', turnId: 'turn-1', turnIndex: 0 },
        { id: 'compaction-9', role: 'system', text: 'Context compacted', messageType: 'contextCompaction', turnId: 'turn-1', turnIndex: 0 },
      ],
      hasMoreOlder: true,
      turnIndexByTurnId: { 'turn-1': 0 },
    })
    let finishResume: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => { finishResume = resolve }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-fast')
    const loading = state.loadMessages('thread-fast')
    await flushMicrotasks()
    expect(state.messages.value.map((message) => message.id)).toEqual(['user-1', 'compaction-9'])
    expect(state.isLoadingMessages.value).toBe(false)

    finishResume({
      model: '', modelProvider: '', inProgress: false, activeTurnId: '', subagents: [],
      messages: [
        { id: 'user-1', role: 'user', text: 'Hello', turnId: 'turn-1', turnIndex: 20 },
        { id: 'native-compaction', role: 'system', text: 'Context compacted', messageType: 'contextCompaction', turnId: 'turn-1', turnIndex: 20 },
      ],
      hasMoreOlder: true, turnIndexByTurnId: { 'turn-1': 20 },
    })
    await loading
    expect(state.messages.value.map((message) => message.id)).toEqual(['user-1', 'native-compaction'])
  })
})

describe('turn token throughput', () => {
  it('samples unreported text between usage updates without counting it twice', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn-1' }
    const text = (delta: string) => emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta } })
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-1' } } })
    text('abcd')
    const live = state.selectedTurnThroughput.value
    expect(live).toMatchObject({ startedAtMs: expect.any(Number), estimatedTokens: 1, outputTokens: null })
    text('中文')
    expect(live?.estimatedTokens).toBe(3)
    emit(tokenUsageNotification('thread-1', 'turn-1', 10, 10))
    expect(state.selectedTurnThroughput.value).toMatchObject({ estimatedTokens: 0, outputTokens: 10 })
    text('more')
    emit(tokenUsageNotification('thread-1', 'turn-1', 10, 10))
    expect(state.selectedTurnThroughput.value).toMatchObject({ estimatedTokens: 1, outputTokens: 10 })
    emit(tokenUsageNotification('thread-1', 'turn-1', 12, 2))
    emit({ method: 'turn/completed', params: { ...params, durationMs: 3000, turn: { id: 'turn-1', status: 'completed' } } })
    expect(state.selectedTurnThroughput.value).toMatchObject({ estimatedTokens: 0, outputTokens: 12, durationMs: 3000 })
  })

  it('keeps the first text wait independent of later deltas and full-turn timing', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    let now = 1_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    now = 2_000
    emit({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'reply-1', delta: 'A' } })
    now = 3_000
    emit({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'reply-1', delta: 'B' } })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_100, 100))
    emit({ method: 'turn/completed', params: { threadId: 'thread-1', durationMs: 10_000, turn: { id: 'turn-1', status: 'completed' } } })

    expect(state.selectedTurnThroughput.value).toMatchObject({
      outputTokens: 100,
      firstTextMs: 1_000,
      durationMs: 10_000,
    })
    nowSpy.mockRestore()
  })

  it('exposes live usage and retains the latest completed turn above the composer', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1', startedAt: '2026-09-22T00:00:00.000Z' } } })
    expect(state.selectedTurnThroughput.value?.outputTokens).toBeNull()

    emit(tokenUsageNotification('thread-1', 'turn-1', 1_040, 40))
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 40, durationMs: null })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_040, 40))
    expect(state.selectedTurnThroughput.value?.outputTokens).toBe(40)
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_100, 60))
    expect(state.selectedTurnThroughput.value?.outputTokens).toBe(100)

    emit({ method: 'turn/completed', params: { threadId: 'thread-1', durationMs: 10_000, turn: { id: 'turn-1', status: 'completed' } } })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 100, durationMs: 10_000 })
    state.primeSelectedThread('other-thread')
    expect(state.selectedTurnThroughput.value).toBeNull()
    state.primeSelectedThread('thread-1')
    expect(state.selectedTurnThroughput.value?.outputTokens).toBe(100)

    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-2' } } })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: null, durationMs: null })
    emit({ method: 'turn/completed', params: { threadId: 'thread-1', durationMs: 5_000, turn: { id: 'turn-2', status: 'completed' } } })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: null, durationMs: 5_000 })
  })

  it('restores completed summaries for earlier turns after reload', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    emit({
      method: 'item/completed',
      params: { threadId: 'thread-1', turnId: 'turn-1', item: { id: 'reply-1', type: 'agentMessage', text: 'First' } },
    })
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', durationMs: 10_000, turn: { id: 'turn-1', status: 'completed' } },
    })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_100, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-2' } } })
    emit({
      method: 'item/completed',
      params: { threadId: 'thread-1', turnId: 'turn-2', item: { id: 'reply-2', type: 'agentMessage', text: 'Second' } },
    })
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', durationMs: 5_000, turn: { id: 'turn-2', status: 'completed' } },
    })

    state.stopPolling()
    expect(window.localStorage.getItem('codex-web-local.turn-summaries.v1')).toContain('turn-1')
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      messages: [
        { id: 'reply-1', role: 'assistant', text: 'First', turnId: 'turn-1' },
        { id: 'reply-2', role: 'assistant', text: 'Second', turnId: 'turn-2' },
      ],
      inProgress: false,
      activeTurnId: null,
      hasMoreOlder: false,
      turnIndexByTurnId: {},
      subagents: [],
    })
    const reloaded = useDesktopState()
    reloaded.primeSelectedThread('thread-1')
    await reloaded.loadMessages('thread-1')

    expect(reloaded.messages.value.map((message) => [message.messageType, message.turnId])).toEqual([
      ['worked', 'turn-1'],
      [undefined, 'turn-1'],
      ['worked', 'turn-2'],
      [undefined, 'turn-2'],
    ])
    expect(reloaded.selectedTurnThroughput.value).toMatchObject({ outputTokens: null, durationMs: 5_000 })
    expect(reloaded.messages.value.filter((message) => message.messageType === 'worked').map((message) => message.text))
      .toEqual(['Worked for 10s', 'Worked for 5s'])
    for (const [index, message] of reloaded.messages.value.entries()) {
      if (message.role === 'assistant') expect(message.createdAtIso).toBe(reloaded.messages.value[index - 1].createdAtIso)
    }
  })

  it('retains the final live assistant reply without a timestamp suffix', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_100, 100))
    emit({
      method: 'item/completed',
      params: { threadId: 'thread-1', turnId: 'turn-1', item: { id: 'reply-1', type: 'agentMessage', text: 'Done' } },
    })
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', durationMs: 10_000, turn: { id: 'turn-1', status: 'completed' } },
    })

    const messages = state.messages.value
    const summaryIndex = messages.findIndex((message) => message.messageType === 'worked')
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 100, durationMs: 10_000 })
    expect(messages[summaryIndex + 1]).toMatchObject({ id: 'reply-1', role: 'assistant', turnId: 'turn-1' })
    expect(messages[summaryIndex + 1].createdAtIso).toBeTruthy()
  })

  it('adds output tokens and average TPS when usage arrives before completion', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    emit(tokenUsageNotification('thread-1', 'turn-1', 2_234, 1_234))
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        durationMs: 10_000,
        turn: { id: 'turn-1', status: 'completed' },
      },
    })

    expect(state.messages.value.find((message) => message.messageType === 'worked')).toMatchObject({
      text: 'Worked for 10s',
    })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 1_234, durationMs: 10_000 })
  })

  it('keeps million-token counts intact for the composer', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_001_000, 1_000_000))
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', durationMs: 10_000, turn: { id: 'turn-1', status: 'completed' } },
    })

    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 1_000_000, durationMs: 10_000 })
  })

  it('patches a completed summary when token usage arrives afterward', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 500, 50))
    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        durationMs: 5_000,
        turn: { id: 'turn-1', status: 'completed' },
      },
    })
    expect(state.messages.value.map((message) => message.text)).toContain('Worked for 5s')

    emit(tokenUsageNotification('thread-1', 'turn-1', 600, 100))

    expect(state.messages.value.find((message) => message.messageType === 'worked')).toMatchObject({
      text: 'Worked for 5s',
    })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 100, durationMs: 5_000 })
  })

  it('uses cumulative deltas across multiple usage updates without double-counting duplicates', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_060, 60))
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_060, 60))
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_120, 60))
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        durationMs: 10_000,
        turn: { id: 'turn-1', status: 'completed' },
      },
    })

    expect(state.messages.value.find((message) => message.messageType === 'worked')).toMatchObject({
      text: 'Worked for 10s',
    })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 120, durationMs: 10_000 })
  })

  it('hides partial rates without a known baseline', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_040, 40))
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_100, 60))
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        durationMs: 10_000,
        turn: { id: 'turn-1', status: 'completed' },
      },
    })

    expect(state.messages.value.find((message) => message.messageType === 'worked')).toMatchObject({
      text: 'Worked for 10s',
    })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: null, firstTextMs: null, durationMs: 10_000 })
  })

  it('ignores usage for another turn and keeps thread accumulators isolated', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    emit(tokenUsageNotification('thread-1', 'other-turn', 1_400, 400))
    emit(tokenUsageNotification('thread-2', 'turn-1', 900, 900))
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_100, 100))
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        durationMs: 10_000,
        turn: { id: 'turn-1', status: 'completed' },
      },
    })

    expect(state.messages.value.find((message) => message.messageType === 'worked')).toMatchObject({
      text: 'Worked for 10s',
    })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 100, durationMs: 10_000 })
  })

  it('keeps an observed first text and usage when the same turn reconnects', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn-1' }
    emit({ method: 'ready' })
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'hello' } })
    emit(tokenUsageNotification('thread-1', 'turn-1', 12, 12))
    const before = state.selectedTurnThroughput.value
    expect(before).toMatchObject({ firstTextMs: expect.any(Number), outputTokens: 12 })
    emit({ method: 'ready' })
    expect(state.selectedTurnThroughput.value).toEqual(before)
  })

  it('leaves unobserved metrics empty when joining a turn in progress', async () => {
    const persistedUsage = tokenUsageNotification('thread-1', 'old-turn', 1_000, 100).params.tokenUsage
    installTestWindow({
      'codex-web-local.thread-token-usage.v1': JSON.stringify({ 'thread-1': persistedUsage }),
    })
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-restored',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
      subagents: [],
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('thread-1')
    await state.loadMessages('thread-1')
    state.startPolling()
    pollingCleanups.push(() => state.stopPolling())
    expect(notificationHandler).toBeDefined()

    notificationHandler!(tokenUsageNotification('thread-1', 'turn-restored', 1_200, 100))
    notificationHandler!(tokenUsageNotification('thread-1', 'turn-restored', 1_250, 50))
    notificationHandler!({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        durationMs: 10_000,
        turn: { id: 'turn-restored', status: 'completed' },
      },
    })

    expect(state.messages.value.find((message) => message.messageType === 'worked')).toMatchObject({
      text: 'Worked for 10s',
    })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: null, firstTextMs: null, durationMs: 10_000 })
  })

  it('does not charge late usage from the previous turn to the next turn', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', durationMs: 5_000, turn: { id: 'turn-1', status: 'completed' } },
    })
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-2' } } })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_100, 100))
    emit(tokenUsageNotification('thread-1', 'turn-2', 1_150, 50))
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', durationMs: 10_000, turn: { id: 'turn-2', status: 'completed' } },
    })

    expect(state.messages.value.find((message) => message.messageType === 'worked')).toMatchObject({
      text: 'Worked for 10s',
    })
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: 50, durationMs: 10_000 })
  })

  it('drops throughput when a same-turn cumulative counter moves backward', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_120, 120))
    emit(tokenUsageNotification('thread-1', 'turn-1', 1_060, 60))
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', durationMs: 10_000, turn: { id: 'turn-1', status: 'completed' } },
    })

    expect(state.messages.value.map((message) => message.text)).toContain('Worked for 10s')
    expect(state.selectedTurnThroughput.value?.outputTokens).toBeNull()
  })

  it.each([
    { name: 'no usage', durationMs: 5_000, usage: null },
    { name: 'a zero duration', durationMs: 0, usage: tokenUsageNotification('thread-1', 'turn-1', 1_100, 100) },
    { name: 'a regressed counter', durationMs: 5_000, usage: tokenUsageNotification('thread-1', 'turn-1', 900, 100) },
  ])('keeps the original summary for $name', async ({ durationMs, usage }) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit(tokenUsageNotification('thread-1', 'previous-turn', 1_000, 100))
    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    if (usage) emit(usage)
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        durationMs,
        turn: { id: 'turn-1', status: 'completed' },
      },
    })

    const expectedDuration = durationMs > 0 ? '5s' : '<1s'
    expect(state.messages.value.map((message) => message.text)).toContain(`Worked for ${expectedDuration}`)
    expect(state.selectedTurnThroughput.value).toMatchObject({ outputTokens: usage ? (durationMs === 0 ? 100 : null) : null, durationMs })
  })
})

describe('filterGroupsByWorkspaceRoots', () => {
  it('keeps projectless chats visible when workspace roots are configured', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'Projectless',
        threads: [thread('projectless-chat', '')],
      },
      {
        projectName: 'allowed-project',
        threads: [thread('allowed-chat', '/tmp/allowed-project')],
      },
      {
        projectName: 'other-project',
        threads: [thread('other-chat', '/tmp/other-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/allowed-project'],
      labels: {},
      active: ['/tmp/allowed-project'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      'Projectless',
      'allowed-project',
    ])
  })

  it('keeps workspace roots with the same folder name as separate projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'api',
        threads: [
          thread('first-api-chat', '/tmp/first/api'),
          thread('second-api-chat', '/tmp/second/api'),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {},
      active: ['/tmp/first/api', '/tmp/second/api'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      '/tmp/first/api',
      '/tmp/second/api',
    ])
  })

  it('uses Codex project-order when workspace roots are hydrated', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('alpha-chat', '/tmp/alpha')],
      },
      {
        projectName: 'beta',
        threads: [thread('beta-chat', '/tmp/beta')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/alpha', '/tmp/beta'],
      labels: {},
      active: ['/tmp/alpha'],
      projectOrder: ['/tmp/beta', '/tmp/alpha'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      'beta',
      'alpha',
    ])
  })

  it('keeps empty duplicate workspace roots visible in Codex project order', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'TestChat',
        threads: [thread('testchat-chat', '/Users/igor/temp/TestChat')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
      labels: {},
      active: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
      projectOrder: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.length])).toEqual([
      ['/Users/igor/Documents/New project 2/TestChat', 0],
      ['/Users/igor/temp/TestChat', 1],
    ])
  })

  it('keeps remote projects from Codex project order visible as empty project rows', () => {
    const groups: UiProjectGroup[] = []
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.length])).toEqual([
      ['remote-project-id', 0],
      ['local-project', 0],
    ])
  })

  it('keeps managed worktree threads under the matching workspace root project', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('worktree-chat', '/Users/igor/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['codex-web-local', ['main-chat', 'worktree-chat']],
    ])
  })

  it('keeps unregistered managed worktrees under the main root when another managed worktree root is registered', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('registered-worktree-chat', '/Users/igor/.codex/worktrees/a77f/codex-web-local', { hasWorktree: true }),
          thread('unregistered-worktree-chat', '/Users/igor/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: [
        '/Users/igor/Git-projects/codex-web-local',
        '/Users/igor/.codex/worktrees/a77f/codex-web-local',
      ],
      labels: {
        '/Users/igor/.codex/worktrees/a77f/codex-web-local': 'codex-web-local2',
      },
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat', 'unregistered-worktree-chat']],
      ['/Users/igor/.codex/worktrees/a77f/codex-web-local', ['registered-worktree-chat']],
    ])
  })

  it('does not group unrelated git worktrees under a same-leaf workspace root project', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('other-git-worktree-chat', '/tmp/other/.git/worktrees/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat']],
    ])
  })
})

describe('removeThreadFromGroups', () => {
  it('removes an archived thread and drops the now-empty project group', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
      {
        projectName: 'archived-project',
        threads: [thread('archive-me', '/tmp/archived-project')],
      },
      {
        projectName: 'beta',
        threads: [thread('keep-beta', '/tmp/beta')],
      },
      {
        projectName: 'empty-workspace-root',
        threads: [],
      },
    ]

    expect(removeThreadFromGroups(groups, 'archive-me').map((group) => [
      group.projectName,
      group.threads.map((row) => row.id),
    ])).toEqual([
      ['alpha', ['keep-alpha']],
      ['beta', ['keep-beta']],
      ['empty-workspace-root', []],
    ])
  })

  it('preserves referential identity when the thread is absent', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
    ]

    expect(removeThreadFromGroups(groups, 'missing-thread')).toBe(groups)
  })
})

describe('workspace roots project persistence helpers', () => {
  it('collects duplicate-path project roots by full path when removing a project', () => {
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {
        '/tmp/first/api': 'First API',
        '/tmp/second/api': 'Second API',
      },
      active: ['/tmp/first/api'],
      projectOrder: ['/tmp/first/api', '/tmp/second/api'],
    }

    expect([...collectWorkspaceRootPathsForProjectRemoval(rootsState, '/tmp/first/api')]).toEqual([
      '/tmp/first/api',
    ])
  })

  it('preserves remote project ids in explicit project order when persisting workspace roots', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'local-project',
        threads: [thread('local-chat', '/tmp/local-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(buildWorkspaceRootsProjectOrderState(rootsState, ['remote-project-id', 'local-project'], groups)).toEqual({
      order: ['/tmp/local-project'],
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
    })
  })

  it('adds visible historical project roots when a newly opened root enables filtering', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'existing-a',
        threads: [thread('existing-a-chat', '/tmp/existing-a')],
      },
      {
        projectName: 'existing-b',
        threads: [thread('existing-b-chat', '/tmp/existing-b')],
      },
      {
        projectName: 'Projectless',
        threads: [thread('projectless-chat', '/home/jz/Documents/Codex/2026-08-12/chat-1')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/new-project'],
      labels: {},
      active: ['/tmp/new-project'],
      projectOrder: ['/tmp/new-project'],
    }

    expect(buildWorkspaceRootsProjectOrderState(
      rootsState,
      ['new-project', 'existing-a', 'existing-b', 'Projectless'],
      groups,
    )).toEqual({
      order: ['/tmp/new-project', '/tmp/existing-a', '/tmp/existing-b'],
      active: ['/tmp/new-project'],
      projectOrder: ['/tmp/new-project', '/tmp/existing-a', '/tmp/existing-b'],
    })
  })

  it('propagates workspace-root save failures when pinning a newly opened project', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'existing-project', threads: [thread('existing-chat', '/tmp/existing-project')] }],
      nextCursor: null,
    })
    gatewayMocks.getWorkspaceRootsState.mockResolvedValue({
      order: ['/tmp/existing-project'],
      labels: {},
      active: ['/tmp/existing-project'],
      projectOrder: ['/tmp/existing-project'],
    })
    gatewayMocks.setWorkspaceRootsState.mockRejectedValueOnce(new Error('workspace roots save failed'))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })

    await expect(state.pinProjectToTop('new-project')).rejects.toThrow('workspace roots save failed')
  })
})

describe('thread unread state helpers', () => {
  const cutoffIso = '2026-05-01T12:00:00.000Z'

  it('uses the initialization cutoff when a thread has no read state', () => {
    expect(isThreadUnreadByLastRead('2026-05-01T11:59:59.000Z', undefined, cutoffIso)).toBe(false)
    expect(isThreadUnreadByLastRead('2026-05-01T12:00:01.000Z', undefined, cutoffIso)).toBe(true)
  })

  it('uses per-thread read state instead of the global cutoff after a thread is read', () => {
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:30:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(false)
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:50:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(true)
  })
})

describe('collaboration mode selection', () => {
  it('can prime an empty selected thread without clearing persisted selection', () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-a',
    })

    const state = useDesktopState()

    expect(state.selectedThreadId.value).toBe('thread-a')

    state.primeSelectedThread('', { persist: false })

    expect(state.selectedThreadId.value).toBe('')
    expect(window.localStorage.getItem('codex-web-local.selected-thread-id.v1')).toBe('thread-a')
  })

  it('does not carry plan mode from new chats into existing threads', () => {
    installTestWindow({
      'codex-web-local.collaboration-mode.v1': 'plan',
    })

    const state = useDesktopState()

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')

    expect(state.selectedCollaborationMode.value).toBe('plan')
    expect(window.localStorage.getItem('codex-web-local.collaboration-mode-by-context.v1')).toBe(null)

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')
    state.primeSelectedThread('thread-b')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('plan')
  })
})

describe('Codex CLI availability', () => {
  it('surfaces a chat runtime error when the app-server bridge cannot find Codex CLI', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockRejectedValue(new Error('Codex CLI is not available. Install @openai/codex or set CODEXUI_CODEX_COMMAND.'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })

    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODEXUI_CODEX_COMMAND.')
  })

  it('clears a previous Codex CLI missing banner when a later refresh fails for another reason', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage
      .mockRejectedValueOnce(new Error('Codex CLI is not available. Install @openai/codex or set CODEXUI_CODEX_COMMAND.'))
      .mockRejectedValueOnce(new Error('Connection lost'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODEXUI_CODEX_COMMAND.')

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.error.value).toBe('Connection lost')
    expect(state.codexCliMissingError.value).toBe('')
  })

})

describe('startup request deduplication', () => {
  it.each([true, false])('preserves a running direct thread outside the first list page with bodyFirst=%s', async (bodyFirst) => {
    installTestWindow()
    let finishList!: (value: unknown) => void
    let finishBody!: (value: unknown) => void
    gatewayMocks.getThreadGroupsPage.mockImplementationOnce(() => new Promise(resolve => { finishList = resolve }))
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finishBody = resolve }))
    gatewayMocks.mutateThreadQueue.mockImplementation(async (_id, operation) => ({ data: { A: [operation.message] } }))
    const state = useDesktopState()
    state.primeSelectedThread('A')
    const list = state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    const body = state.ensureThreadMessagesLoaded('A')
    await flushMicrotasks()
    const listResult = { groups: [{ projectName: 'Project', threads: [thread('B', '/tmp/project')] }], nextCursor: 'next-page' }
    const bodyResult = { model: '', modelProvider: '', messages: [], inProgress: true, activeTurnId: 'turn-A', hasMoreOlder: false, turnIndexByTurnId: {} }
    if (bodyFirst) {
      finishBody(bodyResult)
      await body
      finishList(listResult)
    } else {
      finishList(listResult)
      await list
      finishBody(bodyResult)
    }
    await Promise.all([list, body])
    expect(state.selectedThreadId.value).toBe('A')
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking')
    await state.sendMessageToSelectedThread('queued', [], [], 'queue')
    expect(gatewayMocks.mutateThreadQueue).toHaveBeenCalledWith('A', expect.objectContaining({ type: 'add' }))
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    state.stopPolling()
  })

  it('renders the first thread page without waiting for slow queue or titles and coalesces their initial reads', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }], nextCursor: null,
    })
    let finishQueue: (value: unknown) => void = () => {}
    let finishTitles: (value: unknown) => void = () => {}
    gatewayMocks.getThreadQueueState.mockImplementationOnce(() => new Promise(resolve => { finishQueue = resolve }))
    gatewayMocks.getThreadTitleCache.mockImplementationOnce(() => new Promise(resolve => { finishTitles = resolve }))
    const state = useDesktopState()
    await Promise.all([
      state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false }),
      state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false }),
    ])
    expect(state.projectGroups.value[0]?.threads[0]?.id).toBe('thread-1')
    expect(state.isLoadingThreads.value).toBe(false)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(1)
    finishQueue({ 'thread-1': [{ id: 'queued', text: 'queued', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' }] })
    finishTitles({ titles: { 'thread-1': 'Saved title' } })
    await flushMicrotasks()
    expect(state.selectedThreadQueuedMessages.value.map(message => message.id)).toEqual(['queued'])
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Saved title')
  })

  it.each(['queue', 'titles'] as const)('keeps first-page loading independent of a delayed %s failure', async (kind) => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }], nextCursor: null,
    })
    let reject: (cause: Error) => void = () => {}
    const api = kind === 'queue' ? gatewayMocks.getThreadQueueState : gatewayMocks.getThreadTitleCache
    api.mockImplementationOnce(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest }))
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    expect(state.selectedThread.value?.id).toBe('thread-1')
    expect(state.isLoadingThreads.value).toBe(false)
    reject(new Error(`${kind} unavailable`))
    await flushMicrotasks()
    expect(state.error.value).toBe('')
    expect(state.projectGroups.value[0]?.threads[0]?.id).toBe('thread-1')
  })

  it('does not schedule ancillary work when startup owns a later explicit refresh', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getSkillsList.mockResolvedValue([])
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false, awaitAncillaryRefreshes: true })
    expect(window.setTimeout).not.toHaveBeenCalled()
    for (const api of [gatewayMocks.getCurrentModelConfig, gatewayMocks.getAvailableModelIds, gatewayMocks.getAccountRateLimits, gatewayMocks.getAvailableCollaborationModes, gatewayMocks.getSkillsList]) {
      expect(api).not.toHaveBeenCalled()
    }
    await state.refreshAncillaryState({ includeProviderModels: true })
    for (const api of [gatewayMocks.getCurrentModelConfig, gatewayMocks.getAvailableModelIds, gatewayMocks.getAccountRateLimits, gatewayMocks.getAvailableCollaborationModes, gatewayMocks.getSkillsList]) {
      expect(api).toHaveBeenCalledTimes(1)
    }
    expect(state.availableModelIds.value).toEqual(['gpt-5.5'])
  })

  it('shares a pending title read across later list reads and reuses an empty completed cache', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadTitleCache.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const state = useDesktopState()
    try {
      await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
      nowSpy.mockReturnValue(4000)
      await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
      expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2)
      expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(1)
      finish({ titles: {} })
      await flushMicrotasks()
      nowSpy.mockReturnValue(7000)
      await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
      expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(1)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('retries a failed initial title read on the next ordinary list refresh', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }], nextCursor: null,
    })
    gatewayMocks.getThreadTitleCache
      .mockRejectedValueOnce(new Error('temporary title failure'))
      .mockResolvedValueOnce({ titles: { 'thread-1': 'Recovered title' } })
    const state = useDesktopState()
    try {
      await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
      nowSpy.mockReturnValue(4000)
      await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
      await flushMicrotasks()
      expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
      expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Recovered title')
      expect(state.error.value).toBe('')
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('removes unchanged stale title keys when a forced nonempty cache replaces the snapshot', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project'), thread('thread-2', '/tmp/project')] }], nextCursor: null,
    })
    gatewayMocks.getThreadTitleCache
      .mockResolvedValueOnce({ titles: { 'thread-1': 'Old cached title' } })
      .mockResolvedValueOnce({ titles: { 'thread-2': 'Imported second title' } })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    expect(state.projectGroups.value[0]?.threads.find(row => row.id === 'thread-1')?.title).toBe('Old cached title')
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false, forceThreadRefresh: true })
    const titles = state.projectGroups.value.flatMap(group => group.threads).map(row => [row.id, row.title])
    expect(titles).toContainEqual(['thread-1', 'thread-1'])
    expect(titles).toContainEqual(['thread-2', 'Imported second title'])
  })

  it('does not let the initial title snapshot overwrite a later forced import snapshot', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }], nextCursor: null,
    })
    let finishInitial: (value: unknown) => void = () => {}
    gatewayMocks.getThreadTitleCache
      .mockImplementationOnce(() => new Promise(resolve => { finishInitial = resolve }))
      .mockResolvedValueOnce({ titles: { 'thread-1': 'Imported title' } })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false, forceThreadRefresh: true })
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Imported title')
    finishInitial({ titles: { 'thread-1': 'Old title' } })
    await flushMicrotasks()
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Imported title')
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
  })

  it.each([false, true])('preserves a local rename made during title loading with force=%s', async (force) => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project'), thread('thread-2', '/tmp/project')] }], nextCursor: null,
    })
    gatewayMocks.renameThread.mockResolvedValue(undefined)
    gatewayMocks.persistThreadTitle.mockResolvedValue(undefined)
    const state = useDesktopState()
    if (force) await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadTitleCache.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const refreshing = state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false, forceThreadRefresh: force })
    await flushMicrotasks()
    await state.renameThreadById('thread-1', 'Local rename')
    finish({ titles: { 'thread-1': 'Stale title', 'thread-2': 'Saved second title' } })
    await refreshing
    await flushMicrotasks()
    const titles = state.projectGroups.value.flatMap(group => group.threads).map(row => [row.id, row.title])
    expect(titles).toContainEqual(['thread-1', 'Local rename'])
    expect(titles).toContainEqual(['thread-2', 'Saved second title'])
  })

  it('preserves a generated title while the initial title snapshot is still pending', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    let finishTitles: (value: unknown) => void = () => {}
    gatewayMocks.getThreadTitleCache.mockImplementationOnce(() => new Promise(resolve => { finishTitles = resolve }))
    gatewayMocks.startThread.mockResolvedValue({ threadId: 'generated', model: '', modelProvider: '' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-generated')
    gatewayMocks.generateThreadTitle.mockResolvedValue('Generated title')
    gatewayMocks.persistThreadTitle.mockResolvedValue(undefined)
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    expect(await state.sendMessageToNewThread('First message', '/tmp/project')).toBe('generated')
    await flushMicrotasks()
    finishTitles({ titles: { generated: 'Stale generated title' } })
    await flushMicrotasks()
    expect(state.selectedThread.value?.title).toBe('Generated title')
  })

  it('discards a delayed initial queue snapshot after a local enqueue mutation', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }], nextCursor: null,
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '', modelProvider: '', messages: [], inProgress: true, activeTurnId: 'running-turn', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    let finishQueue: (value: unknown) => void = () => {}
    gatewayMocks.getThreadQueueState.mockImplementationOnce(() => new Promise(resolve => { finishQueue = resolve }))
    gatewayMocks.mutateThreadQueue.mockImplementation(async (_threadId, operation) => ({ data: { 'thread-1': [operation.message] } }))
    const state = useDesktopState()
    await state.refreshAll({ includeAncillaryRefreshes: false })
    expect(state.selectedThread.value?.inProgress).toBe(true)
    await state.sendMessageToSelectedThread('Queued locally', [], [], 'queue')
    expect(gatewayMocks.mutateThreadQueue).toHaveBeenCalledWith('thread-1', expect.objectContaining({
      type: 'add', message: expect.objectContaining({ text: 'Queued locally' }),
    }))
    expect(state.selectedThreadQueuedMessages.value.map(message => message.text)).toEqual(['Queued locally'])
    finishQueue({})
    await flushMicrotasks()
    expect(state.selectedThreadQueuedMessages.value.map(message => message.text)).toEqual(['Queued locally'])
  })

  it('restarts queue and title loaders after stopPolling without letting old responses settle the new loaders', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }], nextCursor: null,
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.subscribeCodexNotifications.mockReturnValue(vi.fn())
    let finishOldQueue: (value: unknown) => void = () => {}
    let finishNewQueue: (value: unknown) => void = () => {}
    let finishOldTitles: (value: unknown) => void = () => {}
    let finishNewTitles: (value: unknown) => void = () => {}
    gatewayMocks.getThreadQueueState
      .mockImplementationOnce(() => new Promise(resolve => { finishOldQueue = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { finishNewQueue = resolve }))
    gatewayMocks.getThreadTitleCache
      .mockImplementationOnce(() => new Promise(resolve => { finishOldTitles = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { finishNewTitles = resolve }))
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    state.stopPolling()
    state.startPolling()
    pollingCleanups.push(() => state.stopPolling())
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
    const queued = (text: string) => ({ id: text, text, imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' })
    finishOldQueue({ 'thread-1': [queued('old')] })
    finishOldTitles({ titles: { 'thread-1': 'Old title' } })
    await flushMicrotasks()
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    expect(state.selectedThread.value?.title).toBe('thread-1')
    await state.refreshAll({ includeSelectedThreadMessages: false, includeAncillaryRefreshes: false })
    expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
    finishNewQueue({ 'thread-1': [queued('new')] })
    finishNewTitles({ titles: { 'thread-1': 'New title' } })
    await flushMicrotasks()
    expect(state.selectedThreadQueuedMessages.value.map(message => message.id)).toEqual(['new'])
    expect(state.selectedThread.value?.title).toBe('New title')
  })

  it('reloads cached thread titles on forced thread refresh', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadTitleCache
      .mockResolvedValueOnce({ titles: {} })
      .mockResolvedValueOnce({ titles: { 'thread-1': 'Imported title' } })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('thread-1')

    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Imported title')
  })

  it('reuses a just-loaded thread list during startup refresh bursts', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })

    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false })
      await state.refreshAll({ includeSelectedThreadMessages: false })

      expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('reuses a just-loaded skills list for the same selected cwd', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([
      {
        name: 'example',
        description: 'Example skill',
        path: '/tmp/project/.agents/skills/example/SKILL.md',
        scope: 'project',
        enabled: true,
      },
    ])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])

    try {
      const state = useDesktopState()
      state.primeSelectedThread('thread-1')
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

      expect(gatewayMocks.getSkillsList).toHaveBeenCalledTimes(1)
      expect(gatewayMocks.getSkillsList).toHaveBeenCalledWith(['/tmp/project'])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('reuses a just-loaded empty skills list for the same selected cwd', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])

    try {
      const state = useDesktopState()
      state.primeSelectedThread('thread-1')
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

      expect(gatewayMocks.getSkillsList).toHaveBeenCalledTimes(1)
      expect(state.installedSkills.value).toEqual([])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('bypasses recent thread-list reuse for event-driven thread refreshes', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })

    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false })
      const callsBeforeNotification = gatewayMocks.getThreadGroupsPage.mock.calls.length
      state.startPolling()
      expect(notificationHandler).toBeDefined()
      notificationHandler!({
        method: 'thread/name/updated',
        params: {
          threadId: 'thread-1',
          threadName: 'Updated title',
        },
      })
      await Promise.resolve()
      await Promise.resolve()

      expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBeGreaterThan(callsBeforeNotification)
    } finally {
      nowSpy.mockRestore()
    }
  })
})

describe('thread goal state', () => {
  const activeGoal = {
    threadId: 'thread-1',
    objective: 'Ship the Goal UI',
    status: 'active' as const,
    tokenBudget: 40_000,
    tokensUsed: 12_500,
    timeUsedSeconds: 90,
    createdAt: 1,
    updatedAt: 2,
  }

  it('deduplicates reads and applies official updated, cleared, and reconnect state', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGoal.mockResolvedValue(activeGoal)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-1')
    await flushMicrotasks()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    expect(gatewayMocks.getThreadGoal).toHaveBeenCalledTimes(1)
    expect(state.selectedThreadGoal.value).toEqual(activeGoal)

    state.startPolling()
    notificationHandler!({
      method: 'thread/goal/updated',
      params: { threadId: 'thread-1', goal: { ...activeGoal, status: 'paused', timeUsedSeconds: 120 } },
    })
    expect(state.selectedThreadGoal.value).toMatchObject({ status: 'paused', timeUsedSeconds: 120 })

    notificationHandler!({ method: 'thread/goal/cleared', params: { threadId: 'thread-1' } })
    expect(state.selectedThreadGoal.value).toBe(null)

    gatewayMocks.getThreadGoal.mockResolvedValue({ ...activeGoal, objective: 'Restored from Codex' })
    notificationHandler!({ method: 'ready' })
    await flushMicrotasks()
    expect(gatewayMocks.getThreadGoal).toHaveBeenCalledTimes(2)
    expect(state.selectedThreadGoal.value?.objective).toBe('Restored from Codex')
  })

  it('updates or clears budget while editing and uses official status and clear calls', async () => {
    installTestWindow()
    const completeGoal = { ...activeGoal, status: 'complete' as const }
    gatewayMocks.getThreadGoal.mockResolvedValue(completeGoal)
    gatewayMocks.setThreadGoal
      .mockResolvedValueOnce({ ...completeGoal, objective: 'Continue the task', status: 'active', tokenBudget: 60_000, tokensUsed: 0, timeUsedSeconds: 0 })
      .mockResolvedValueOnce({ ...completeGoal, objective: 'Continue the task', status: 'active', tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 })
      .mockResolvedValueOnce({ ...completeGoal, status: 'paused' })
    const state = useDesktopState()
    state.primeSelectedThread('thread-1')
    await flushMicrotasks()

    await expect(state.saveSelectedThreadGoal('Continue the task', 60_000)).resolves.toBe(true)
    await expect(state.saveSelectedThreadGoal('Continue the task', null)).resolves.toBe(true)
    await expect(state.setSelectedThreadGoalStatus('paused')).resolves.toBe(true)
    await expect(state.clearSelectedThreadGoal()).resolves.toBe(true)

    expect(gatewayMocks.setThreadGoal).toHaveBeenNthCalledWith(1, 'thread-1', {
      objective: 'Continue the task',
      status: 'active',
      tokenBudget: 60_000,
    })
    expect(gatewayMocks.setThreadGoal).toHaveBeenNthCalledWith(2, 'thread-1', {
      objective: 'Continue the task',
      status: 'active',
      tokenBudget: null,
    })
    expect(gatewayMocks.setThreadGoal).toHaveBeenNthCalledWith(3, 'thread-1', { status: 'paused' })
    expect(gatewayMocks.clearThreadGoal).toHaveBeenCalledWith('thread-1')
    expect(state.selectedThreadGoal.value).toBe(null)
  })

  it('starts restored active-turn time at the first local observation', async () => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-restored',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-1')

    const beforeLoad = Date.now()
    await state.loadMessages('thread-1')
    const afterLoad = Date.now()

    expect(state.selectedThreadGoalActiveTurnStartedAtMs.value).toBeGreaterThanOrEqual(beforeLoad)
    expect(state.selectedThreadGoalActiveTurnStartedAtMs.value).toBeLessThanOrEqual(afterLoad)

    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-restored',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    state.stopPolling()
    await state.loadMessages('thread-1')

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('thread-1')
    expect(state.selectedThreadGoalActiveTurnStartedAtMs.value).toBeGreaterThanOrEqual(beforeLoad)
  })
})

describe('turn completion lifecycle', () => {
  it('adds current subAgentActivity notifications to the selected parent', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        item: {
          id: 'activity-1',
          type: 'subAgentActivity',
          kind: 'started',
          agentThreadId: 'agent-1',
          agentPath: '/root/agent-1',
        },
      },
    })
    emit({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        item: {
          id: 'activity-2',
          type: 'subAgentActivity',
          kind: 'interacted',
          agentThreadId: 'agent-1',
          agentPath: '/root/agent-1',
        },
      },
    })
    emit({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        item: {
          id: 'activity-3',
          type: 'subAgentActivity',
          kind: 'interacted',
          agentThreadId: 'agent-2',
          agentPath: '/root/agent-2',
        },
      },
    })
    emit({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        item: {
          id: 'activity-4',
          type: 'subAgentActivity',
          kind: 'interrupted',
          agentThreadId: 'agent-1',
          agentPath: '/root/agent-1',
        },
      },
    })
    emit({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        item: {
          id: 'activity-5',
          type: 'subAgentActivity',
          kind: 'started',
          agentThreadId: '',
          agentPath: '/root/ignored',
        },
      },
    })

    expect(state.selectedThreadSubagents.value).toEqual([
      {
        threadId: 'agent-1',
        prompt: '',
        status: 'shutdown',
        message: '/root/agent-1',
        messageSource: 'activity',
        communications: [],
      },
      {
        threadId: 'agent-2',
        prompt: '',
        status: 'unknown',
        message: '/root/agent-2',
        messageSource: 'activity',
        communications: [],
      },
    ])
  })

  it('keeps a thread running and unread false while fallback retry starts', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-primary',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-primary',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.rollbackThread.mockResolvedValue([])
    gatewayMocks.interruptThreadTurn.mockRejectedValue(new Error('stop rejected for lifecycle test'))
    let resolveFallbackStart: ((turnId: string) => void) | undefined
    let markFallbackStartSettled: (() => void) | undefined
    const fallbackStartSettled = new Promise<void>((resolve) => {
      markFallbackStartSettled = resolve
    })
    gatewayMocks.startThreadTurn
      .mockResolvedValueOnce('turn-primary')
      .mockImplementationOnce(async () => {
        const turnId = await new Promise<string>((resolve) => {
          resolveFallbackStart = resolve
        })
        markFallbackStartSettled?.()
        return turnId
      })

    await state.sendMessageToSelectedThread('retry this request')
    emit({
      method: 'turn/started',
      params: {
        threadId: 'thread-1',
        turn: { id: 'turn-primary' },
      },
    })
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        turn: {
          id: 'turn-primary',
          status: 'failed',
          error: { message: 'model is not supported' },
        },
      },
    })

    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
      inProgress: true,
      unread: false,
    })
    await vi.waitFor(() => {
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    })

    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    await state.loadMessages('thread-1', { silent: true })

    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
      inProgress: true,
      unread: false,
    })
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith(
      'thread-1',
      'retry this request',
      [],
      'gpt-5.4-mini',
      'medium',
      undefined,
      [],
      'default',
      undefined,
    )
    resolveFallbackStart?.('turn-fallback')
    await fallbackStartSettled
    await flushMicrotasks()

    await state.interruptSelectedThreadTurn()
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith('thread-1', 'turn-fallback')
    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
      inProgress: true,
      unread: false,
    })

    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-fallback', status: 'interrupted' } },
    })
    await flushMicrotasks()

    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
      inProgress: false,
      unread: false,
    })
    await state.interruptSelectedThreadTurn()
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
  })

  it('marks a successful background completion unread', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('other-thread')

    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    })

    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
      inProgress: false,
      unread: true,
    })

    const refreshedThread = thread('thread-1', '/tmp/project')
    refreshedThread.updatedAtIso = '2099-01-01T00:00:00.000Z'
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [refreshedThread] }],
      nextCursor: null,
    })
    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })
    expect(state.projectGroups.value[0]?.threads[0]?.unread).toBe(true)

    gatewayMocks.resumeThread.mockResolvedValue({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    state.primeSelectedThread('thread-1')
    await state.loadMessages('thread-1')
    expect(state.projectGroups.value[0]?.threads[0]?.unread).toBe(false)
  })

  it('does not mark a selected successful thread unread', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')

    emit({
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    })
    emit({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
    })

    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
      inProgress: false,
      unread: false,
    })
  })

  it('refreshes a background parent after a known subagent completes', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.resumeThread.mockResolvedValue({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
      subagents: [{
        threadId: 'agent-1',
        prompt: 'Inspect the gateway',
        status: 'running',
        message: 'Reading files',
      }],
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
      subagents: [{
        threadId: 'agent-1',
        prompt: 'Inspect the gateway',
        status: 'completed',
        message: 'Gateway checked',
      }],
    })

    await state.loadMessages('thread-1')
    state.primeSelectedThread('other-thread')
    emit({
      method: 'turn/completed',
      params: { threadId: 'agent-1', turn: { id: 'agent-turn-1', status: 'completed' } },
    })

    state.primeSelectedThread('thread-1')
    await state.loadMessages('thread-1')

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('thread-1')
    expect(state.selectedThreadSubagents.value).toMatchObject([{
      threadId: 'agent-1',
      status: 'completed',
      message: 'Gateway checked',
    }])
  })

  it.each(['failed', 'interrupted', 'declined', 'timeout', 'future-terminal-status'])(
    'does not mark a background %s completion unread',
    async (status) => {
      const { state, emit } = await setupTurnLifecycleNotificationState('other-thread')

      emit({
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      })
      emit({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status } },
      })

      expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
        inProgress: false,
        unread: false,
      })
    },
  )

  it.each(['failed', 'interrupted', 'declined', 'timeout', 'future-terminal-status'])(
    'keeps a background %s completion read after its refreshed summary advances',
    async (status) => {
      const { state, emit } = await setupTurnLifecycleNotificationState('other-thread')

      emit({
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      })
      emit({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status } },
      })

      const refreshedThread = thread('thread-1', '/tmp/project')
      refreshedThread.updatedAtIso = '2099-01-01T00:00:00.000Z'
      gatewayMocks.getThreadGroupsPage.mockResolvedValue({
        groups: [{ projectName: 'Project', threads: [refreshedThread] }],
        nextCursor: null,
      })
      await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

      expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
        inProgress: false,
        unread: false,
      })
    },
  )
})

describe('live error overlay', () => {
  it('shows the default thinking overlay while a selected thread is in progress without activity events', async () => {
    installTestWindow()
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'create todo list app',
          messageType: 'userMessage',
        },
      ],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-thinking')
    await state.loadMessages('thread-thinking')

    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking',
      reasoningText: '',
      errorText: '',
    })
  })

  it('keeps a new live error visible when an older persisted turn error exists', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'old-error',
          role: 'system',
          text: 'old persisted failure',
          messageType: 'turnError',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-with-errors')
    await state.loadMessages('thread-with-errors')
    state.startPolling()

    notificationHandler?.({
      method: 'turn/completed',
      params: {
        threadId: 'thread-with-errors',
        turnId: 'new-turn',
        turn: {
          id: 'new-turn',
          status: 'failed',
          error: { message: 'new live failure' },
        },
      },
    })

    expect(state.selectedLiveOverlay.value?.errorText).toBe('new live failure')
  })

  it('suppresses a live error only after that same error has persisted', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'persisted-error',
          role: 'system',
          text: 'same failure',
          messageType: 'turnError',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-with-persisted-error')
    await state.loadMessages('thread-with-persisted-error')
    state.startPolling()

    notificationHandler?.({
      method: 'turn/completed',
      params: {
        threadId: 'thread-with-persisted-error',
        turnId: 'same-turn',
        turn: {
          id: 'same-turn',
          status: 'failed',
          error: { message: 'same failure' },
        },
      },
    })

    expect(state.selectedLiveOverlay.value).toBe(null)
  })
})

describe('side conversation lifecycle', () => {
  it('does not deliver a delayed first message to a replacement side thread under the same parent', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    await state.clearSideConversation()
    let finish!: () => void
    gatewayMocks.startSideConversation.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ threadId: 'old-side' })
    }))
    const pending = state.sendSideConversationMessage('old message')
    await flushMicrotasks()
    state.primeSelectedThread('thread-2')
    state.primeSelectedThread('thread-1')
    gatewayMocks.startSideConversation.mockResolvedValueOnce({ threadId: 'replacement' })
    await state.openSideConversation('thread-1')
    finish()
    await pending
    expect(state.sideConversationThreadId.value).toBe('replacement')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('keeps a first message available for retry if the cleared side context cannot start', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    await state.clearSideConversation()
    gatewayMocks.startSideConversation.mockRejectedValueOnce(new Error('offline'))
    const skills = [{ name: 'review', path: '/skills/review' }]
    await state.sendSideConversationMessage('retry', ['image'], skills)
    expect(state.isSideConversationVisible.value).toBe(true)
    expect(state.sideConversationError.value).toBe('offline')
    expect(state.sideConversationQueuedMessages.value).toMatchObject([{ text: 'retry', imageUrls: ['image'], skills }])
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('retried')
    await state.steerSideConversationQueuedMessage(state.sideConversationQueuedMessages.value[0]!.id)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.sideConversationQueuedMessages.value).toEqual([])
  })

  it('keeps the side queue in memory across main queue refreshes and drains each turn once', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.5', modelProvider: 'codex', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('side-first').mockResolvedValueOnce('side-next')
    await state.openSideConversation('thread-1')
    expect(state.error.value).toBe('')
    expect(state.sideConversationThreadId.value).toBe('side-thread-default')
    await state.sendSideConversationMessage('first')
    expect(state.isSideConversationInProgress.value).toBe(true)
    await state.sendSideConversationMessage('next', [], [], 'queue')
    await state.sendSideConversationMessage('last', [], [], 'queue')
    expect(state.sideConversationQueuedMessages.value).toHaveLength(2)
    gatewayMocks.getThreadQueueState.mockResolvedValue({ 'thread-1': [{ id: 'main-q', text: 'main', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' }] })
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'main-turn' } } })
    await flushMicrotasks()
    expect(state.sideConversationQueuedMessages.value.map((item) => item.text)).toEqual(['next', 'last'])
    state.removeQueuedMessage('main-q')
    expect(gatewayMocks.mutateThreadQueue).not.toHaveBeenCalled()
    expect(state.sideConversationQueuedMessages.value).toHaveLength(2)
    const completed = { method: 'turn/completed', params: { threadId: 'side-thread-default', turn: { id: 'side-first', status: 'completed' } } }
    emit(completed)
    await flushMicrotasks()
    emit(completed)
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn.mock.calls.map((call) => call[1])).toEqual(['first', 'next'])
    expect(state.sideConversationQueuedMessages.value.map((item) => item.text)).toEqual(['last'])
    expect(state.isSideConversationInProgress.value).toBe(true)
    expect(JSON.stringify(vi.mocked(window.localStorage.setItem).mock.calls)).not.toContain('side-thread-default')
    emit({ method: 'turn/completed', params: { threadId: 'side-thread-default', turn: { id: 'side-next', status: 'interrupted' } } })
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.sideConversationQueuedMessages.value).toHaveLength(1)
    state.endSideConversation()
    expect(state.sideConversationQueuedMessages.value).toEqual([])
  })

  it('sends a skill-only steer to the active main and side conversations', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const skills = [{ name: 'review', path: '/skills/review/SKILL.md' }]
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.5', modelProvider: 'codex', messages: [], inProgress: true, activeTurnId: 'active', hasMoreOlder: false, turnIndexByTurnId: {} })
    gatewayMocks.startThreadTurn.mockResolvedValue('active')
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'active' } } })
    await state.sendMessageToSelectedThread('', [], skills, 'steer')
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn.mock.calls.at(-1)?.[5]).toEqual(skills)
    await state.openSideConversation('thread-1')
    emit({ method: 'turn/started', params: { threadId: 'side-thread-default', turn: { id: 'side-turn' } } })
    gatewayMocks.startThreadTurn.mockResolvedValue('side-turn')
    await state.sendSideConversationMessage('', [], skills, 'steer')
    expect(state.sideConversationMessages.value.at(-1)).toMatchObject({ skills, text: '', messageType: 'userMessage.optimistic.steer' })
    expect(gatewayMocks.startThreadTurn.mock.calls.at(-1)?.[5]).toEqual(skills)
  })

  it('queues during a side turn and steers with the selected model and skills', async () => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.5', modelProvider: 'codex', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    gatewayMocks.startThreadTurn.mockResolvedValue('side-turn-1')
    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    await state.openSideConversation('parent-thread')
    state.setSideConversationModel('gpt-5.5')
    state.setSideConversationReasoningEffort('high')
    await state.sendSideConversationMessage('first')
    await state.sendSideConversationMessage('later', [], [], 'queue')
    expect(state.sideConversationQueuedMessages.value.map((item) => item.text)).toEqual(['later'])
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)

    await state.sendSideConversationMessage('change direction', [], [{ name: 'review', path: '/skills/review' }], 'steer')
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith(
      'side-thread-default', 'change direction', [], 'gpt-5.5', 'high',
      [{ name: 'review', path: '/skills/review' }], [], 'default', undefined,
    )
    expect(state.sideConversationMessages.value.at(-1)).toEqual(expect.objectContaining({
      text: 'change direction', messageType: 'userMessage.optimistic.steer',
    }))
  })

  it.each(['completed', 'batched'])('keeps %s side output before steering and later output in arrival order', async (delivery) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T02:17:08.000Z'))
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.startThreadTurn.mockResolvedValue('side-turn')
    await state.openSideConversation('thread-1')
    const mainMessages = state.messages.value
    await state.sendSideConversationMessage('first')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })

    vi.setSystemTime(new Date('2026-10-20T02:17:18.000Z'))
    if (delivery === 'completed') {
      emit({ method: 'item/completed', params: { ...params, item: { id: 'before', type: 'agentMessage', text: 'before steer' } } })
    } else {
      emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'before', delta: 'before steer' } })
    }
    // Starting the next item must flush text received inside the batching interval.
    emit({ method: 'item/started', params: { ...params, item: { id: 'command-before', type: 'commandExecution', command: 'echo before' } } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'command-before', delta: 'before output' } })
    vi.setSystemTime(new Date('2026-10-20T02:19:17.000Z'))
    await state.sendSideConversationMessage('steer')

    const labels = () => state.sideConversationMessages.value.filter((message) => message.messageType !== 'worked')
      .map((message) => message.role === 'user' ? message.text : message.id)
    expect(labels()).toEqual(['first', 'before', 'command-before', 'steer'])
    expect(state.sideConversationMessages.value.find((message) => message.id === 'command-before')?.commandExecution?.aggregatedOutput).toBe('before output')

    vi.setSystemTime(new Date('2026-10-20T02:19:47.000Z'))
    emit({ method: 'item/completed', params: { ...params, item: { id: 'after', type: 'agentMessage', text: 'after steer' } } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'command-before', type: 'commandExecution', command: 'echo before', status: 'completed', aggregatedOutput: 'before output', exitCode: 0 } } })
    expect(labels()).toEqual(['first', 'before', 'command-before', 'steer', 'after'])
    expect(state.sideConversationMessages.value.find((message) => message.id === 'command-before')?.createdAtIso).toBe('2026-10-20T02:17:18.000Z')

    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'after', delta: ' + pending tail' } })
    await state.sendSideConversationMessage('steer again')
    expect(state.sideConversationMessages.value.find((message) => message.id === 'after')?.text).toBe('after steer + pending tail')
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'after-again', delta: 'after again' } })
    emit({ method: 'turn/plan/updated', params: { ...params, plan: [{ step: 'Check', status: 'inProgress' }] } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: ' + plan delta' } })
    expect(labels()).toEqual(['first', 'before', 'command-before', 'steer', 'after', 'steer again', 'after-again', 'side-turn:plan'])
    expect(state.sideConversationMessages.value.at(-1)?.text).toContain(' + plan delta')

    const confirmed = state.sideConversationMessages.value.map((message, index) => message.role === 'user'
      ? { ...message, id: `confirmed-${index}`, messageType: 'userMessage' } : message)
    gatewayMocks.getLatestThreadMessages.mockResolvedValue({
      messages: confirmed, inProgress: true, activeTurnId: params.turnId, hasMoreOlder: false,
      turnIndexByTurnId: { [params.turnId]: 0 },
    })
    await state.loadLatestMessages(params.threadId)
    expect(state.sideConversationMessages.value.map((message) => message.id)).toEqual(confirmed.map((message) => message.id))
    emit({ method: 'turn/completed', params: { ...params, turn: { id: params.turnId, status: 'completed' } } })
    expect(labels()).toEqual(['first', 'before', 'command-before', 'steer', 'after', 'steer again', 'after-again', 'side-turn:plan'])
    expect(state.messages.value).toEqual(mainMessages)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    state.endSideConversation()
    await state.openSideConversation('thread-1')
    expect(state.sideConversationMessages.value).toEqual([])
  })

  it('keeps confirmed steering in server order before later side turns', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.startThreadTurn.mockResolvedValue('side-turn')
    await state.openSideConversation('thread-1')
    await state.sendSideConversationMessage('first')
    await state.sendSideConversationMessage('steer')
    emit({ method: 'item/completed', params: { threadId: 'side-thread-default', turnId: 'side-turn', item: { id: 'reply', type: 'agentMessage', text: 'live output' } } })
    const messages: UiMessage[] = [
      { id: 'first', role: 'user', text: 'first', turnId: 'side-turn', turnIndex: 0 },
      { id: 'steer', role: 'user', text: 'steer', turnId: 'side-turn', turnIndex: 0, messageType: 'userMessage.steer' },
      { id: 'reply', role: 'assistant', text: 'live output', turnId: 'side-turn', turnIndex: 0 },
      { id: 'next', role: 'user', text: 'next question', turnId: 'next-turn', turnIndex: 1 },
      { id: 'next-reply', role: 'assistant', text: 'next answer', turnId: 'next-turn', turnIndex: 1 },
    ]
    gatewayMocks.getLatestThreadMessages.mockResolvedValue({ messages, inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { 'side-turn': 0, 'next-turn': 1 } })
    await state.loadLatestMessages('side-thread-default')
    expect(state.sideConversationMessages.value.map((message) => message.id)).toEqual(messages.map((message) => message.id))
    await state.loadLatestMessages('side-thread-default')
    expect(state.sideConversationMessages.value.map((message) => message.id)).toEqual(messages.map((message) => message.id))
  })

  it('minimizes and restores the same child without forking again', async () => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4',
      modelProvider: 'codex',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-minimized' })

    const state = useDesktopState()
    state.primeSelectedThread('parent-minimized')
    await state.openSideConversation('parent-minimized')
    state.hideSideConversation()

    expect(state.isSideConversationOpen.value).toBe(true)
    expect(state.isSideConversationVisible.value).toBe(false)
    expect(state.sideConversationThreadId.value).toBe('side-minimized')

    await state.openSideConversation('parent-minimized')

    expect(state.isSideConversationVisible.value).toBe(true)
    expect(state.sideConversationThreadId.value).toBe('side-minimized')
    expect(gatewayMocks.startSideConversation).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.discardSideConversationThreadInBackground).not.toHaveBeenCalled()
  })

  it('waits for an in-flight parent restore before forking with its model and provider', async () => {
    installTestWindow()
    let resolveResume: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => {
      resolveResume = resolve
    }))
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-delayed-provider' })

    const state = useDesktopState()
    state.primeSelectedThread('parent-delayed-provider')
    const loadPromise = state.loadMessages('parent-delayed-provider')
    const openPromise = state.openSideConversation('parent-delayed-provider', 'stale-model', 'medium')

    expect(gatewayMocks.startSideConversation).not.toHaveBeenCalled()
    resolveResume({
      model: 'big-pickle',
      modelProvider: 'opencode_zen',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    await Promise.all([loadPromise, openPromise])

    expect(gatewayMocks.startSideConversation).toHaveBeenCalledWith(
      'parent-delayed-provider',
      'big-pickle',
      'medium',
      'opencode_zen',
      expect.any(Function),
    )
  })

  it('does not fork after the parent thread changes during restore', async () => {
    installTestWindow()
    let resolveResume: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => {
      resolveResume = resolve
    }))

    const state = useDesktopState()
    state.primeSelectedThread('parent-opening')
    const loadPromise = state.loadMessages('parent-opening')
    const openPromise = state.openSideConversation('parent-opening')
    state.primeSelectedThread('other-thread')
    resolveResume({
      model: 'gpt-5.4',
      modelProvider: 'codex',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    await Promise.all([loadPromise, openPromise])

    expect(gatewayMocks.startSideConversation).not.toHaveBeenCalled()
    expect(state.isSideConversationOpen.value).toBe(false)
  })

  it('does not fork after explicit close during parent restore', async () => {
    installTestWindow()
    let resolveResume: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => {
      resolveResume = resolve
    }))

    const state = useDesktopState()
    state.primeSelectedThread('parent-explicit-opening')
    const loadPromise = state.loadMessages('parent-explicit-opening')
    const openPromise = state.openSideConversation('parent-explicit-opening')
    state.endSideConversation()
    resolveResume({
      model: 'gpt-5.4',
      modelProvider: 'codex',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    await Promise.all([loadPromise, openPromise])

    expect(gatewayMocks.startSideConversation).not.toHaveBeenCalled()
    expect(state.isSideConversationOpen.value).toBe(false)
  })

  it('forces provider restore after a recent transient load failure', async () => {
    installTestWindow()
    gatewayMocks.resumeThread
      .mockRejectedValueOnce(new Error('temporary restore failure'))
      .mockResolvedValueOnce({
        model: 'big-pickle',
        modelProvider: 'opencode_zen',
        messages: [],
        inProgress: false,
        activeTurnId: '',
        hasMoreOlder: false,
        turnIndexByTurnId: {},
      })

    const state = useDesktopState()
    state.primeSelectedThread('parent-transient-provider')
    await expect(state.loadMessages('parent-transient-provider')).rejects.toThrow('temporary restore failure')
    await state.openSideConversation('parent-transient-provider', 'big-pickle', 'medium')

    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.startSideConversation).toHaveBeenCalledWith(
      'parent-transient-provider',
      'big-pickle',
      'medium',
      'opencode_zen',
      expect.any(Function),
    )
  })

  it('forks with the parent thread runtime provider id', async () => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'big-pickle',
      modelProvider: 'opencode_zen',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-zen' })

    const state = useDesktopState()
    state.primeSelectedThread('parent-zen')
    await state.loadMessages('parent-zen')
    await state.openSideConversation('parent-zen', 'big-pickle', 'medium')

    expect(gatewayMocks.startSideConversation).toHaveBeenCalledWith(
      'parent-zen',
      'big-pickle',
      'medium',
      'opencode_zen',
      expect.any(Function),
    )
  })

  it('uses the creation model and Thinking value for later side turns', async () => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.6', modelProvider: 'codex', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-snapshot' })
    gatewayMocks.startThreadTurn.mockResolvedValue('side-turn')

    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    await state.openSideConversation('parent-thread', 'gpt-5.6', 'high')
    state.setSelectedModelId('gpt-5.4-mini')
    state.setSelectedReasoningEffort('low')
    await state.sendSideConversationMessage('question')

    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
      'side-snapshot',
      'question',
      [],
      'gpt-5.6',
      'high',
      undefined,
      [],
      'default',
      undefined,
    )
  })

  it('does not reload an already restored default-provider parent', async () => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4',
      modelProvider: '',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.startSideConversation
      .mockResolvedValueOnce({ threadId: 'side-default-a' })
      .mockResolvedValueOnce({ threadId: 'side-default-b' })

    const state = useDesktopState()
    state.primeSelectedThread('parent-default')
    await state.loadMessages('parent-default')
    await state.openSideConversation('parent-default')
    state.discardSideConversationInBackground()
    await state.openSideConversation('parent-default')

    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
  })

  it('clears the UI immediately and cleans up in the background', async () => {
    installTestWindow()
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-background' })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{
        projectName: 'Project',
        threads: [
          thread('parent-thread', '/tmp/project'),
          thread('side-background', '/tmp/project'),
        ],
      }],
      nextCursor: null,
    })

    const state = useDesktopState()
    await state.openSideConversation('parent-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.endSideConversation()
    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

    expect(state.isSideConversationOpen.value).toBe(false)
    expect(state.sideConversationThreadId.value).toBe('')
    expect(state.projectGroups.value.flatMap((group) => group.threads).map((row) => row.id)).toEqual([
      'parent-thread',
    ])
    expect(gatewayMocks.discardSideConversationThreadInBackground).toHaveBeenCalledWith(
      'side-background',
      '',
    )
  })

  it('adopts the side child before thread setup completes', async () => {
    installTestWindow()
    let finishStart: () => void = () => {}
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.6',
      modelProvider: 'codex',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
      subagents: [],
    })
    gatewayMocks.startSideConversation.mockImplementation((
      _parentThreadId: string,
      _model?: string,
      _effort?: string,
      _modelProvider?: string,
      onThreadCreated?: (threadId: string) => void,
    ) => {
      onThreadCreated?.('side-opening')
      return new Promise<{ threadId: string }>((resolve) => {
        finishStart = () => resolve({ threadId: 'side-opening' })
      })
    })

    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    await state.loadMessages('parent-thread')
    const openPromise = state.openSideConversation('parent-thread', 'gpt-5.6', 'high')
    await flushMicrotasks()

    expect(state.sideConversationThreadId.value).toBe('side-opening')
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled()

    finishStart()
    await openPromise
  })

  it('keeps side events in memory across metadata sync and subsequent turns', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-memory' })
    await state.openSideConversation('thread-1')
    gatewayMocks.resumeThread.mockClear()
    gatewayMocks.getThreadDetail.mockClear()
    emit({ method: 'turn/started', params: { threadId: 'side-memory', turn: { id: 'turn-1' } } })
    emit({ method: 'item/completed', params: { threadId: 'side-memory', turnId: 'turn-1', item: { id: 'reply-1', type: 'agentMessage', text: 'answer kept in memory' } } })
    emit({ method: 'turn/completed', params: { threadId: 'side-memory', turn: { id: 'turn-1', status: 'completed' } } })
    await state.loadMessages('side-memory', { force: true })
    emit({ method: 'turn/started', params: { threadId: 'side-memory', turn: { id: 'turn-2' } } })
    expect(state.sideConversationMessages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'answer kept in memory' }),
    ]))
    expect(gatewayMocks.getThreadSummary).toHaveBeenCalledWith('side-memory')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(vi.mocked(window.localStorage.setItem).mock.calls.flat().join(' ')).not.toContain('answer kept in memory')
  })

  it('ignores a side-thread restore that finishes after the side conversation closes', async () => {
    installTestWindow()
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-closed-during-load' })
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      model: 'gpt-5.6', modelProvider: 'codex', messages: [], inProgress: false,
      activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, subagents: [],
    })

    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    await state.loadMessages('parent-thread')
    await state.openSideConversation('parent-thread')

    let finishSideRestore: (value: unknown) => void = () => {}
    gatewayMocks.getThreadSummary.mockImplementationOnce(() => new Promise((resolve) => {
      finishSideRestore = resolve
    }))
    const loadPromise = state.loadMessages('side-closed-during-load', { force: true })
    await Promise.resolve()
    state.endSideConversation()
    finishSideRestore({
      model: 'gpt-5.6', modelProvider: 'codex',
      messages: [{ id: 'inherited', role: 'assistant', text: 'old', turnId: 'parent-turn', turnIndex: 0 }],
      inProgress: false, activeTurnId: '', hasMoreOlder: true,
      turnIndexByTurnId: { 'parent-turn': 0 }, subagents: [],
    })
    await loadPromise
    state.primeSelectedThread('side-closed-during-load')

    expect(state.messages.value).toEqual([])
    expect(state.readModelIdForThread('side-closed-during-load')).toBe('')
  })

  it('detaches the side conversation without discarding it when the main thread changes', async () => {
    installTestWindow()
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-stays-open' })

    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    await state.openSideConversation('parent-thread')
    state.primeSelectedThread('other-main-thread')

    expect(state.isSideConversationOpen.value).toBe(false)
    expect(state.sideConversationParentThreadId.value).toBe('')
    expect(state.sideConversationThreadId.value).toBe('')
    await flushMicrotasks()
    expect(gatewayMocks.discardSideConversationThreadInBackground).not.toHaveBeenCalled()
  })

  it('clears in place and only creates another context on the next send', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('thread-1')
    await state.openSideConversation('thread-1')
    await state.clearSideConversation()
    expect(state.isSideConversationVisible.value).toBe(true)
    expect(state.sideConversationThreadId.value).toBe('')
    expect(state.sideConversationMessages.value).toEqual([])
    expect(gatewayMocks.startSideConversation).toHaveBeenCalledTimes(1)
    gatewayMocks.startSideConversation.mockResolvedValueOnce({ threadId: 'fresh-side' })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('new-turn')
    await state.sendSideConversationMessage('new question')
    expect(state.sideConversationThreadId.value).toBe('fresh-side')
  })

  it('keeps the side conversation open when the parent thread is selected again', async () => {
    installTestWindow()
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-same-parent' })

    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    await state.openSideConversation('parent-thread')
    state.primeSelectedThread('parent-thread')

    expect(state.isSideConversationOpen.value).toBe(true)
    expect(state.sideConversationThreadId.value).toBe('side-same-parent')
    expect(gatewayMocks.discardSideConversationThreadInBackground).not.toHaveBeenCalled()
  })

  it('clears a retrying side error after the next side event', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-reconnect' })

    const state = useDesktopState()
    state.startPolling()
    await state.openSideConversation('parent-thread')
    notificationHandler({
      method: 'turn/started',
      params: { threadId: 'side-reconnect', turn: { id: 'side-reconnect-turn' } },
    })
    notificationHandler({
      method: 'error',
      params: { threadId: 'side-reconnect', message: 'Reconnecting', willRetry: true },
    })

    expect(state.sideConversationLiveOverlay.value?.errorText).toBe('Reconnecting')
    expect(state.sideConversationError.value).toBe('')

    notificationHandler({
      method: 'server/request',
      params: {
        id: 30,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: 'side-reconnect',
          turnId: 'side-reconnect-turn',
          itemId: 'side-reconnect-item',
        },
      },
    })

    expect(state.sideConversationLiveOverlay.value?.errorText).toBe('')
    expect(state.sideConversationServerRequests.value).toHaveLength(1)
    expect(state.isSideConversationOpen.value).toBe(true)
    state.stopPolling()
  })

  it('refreshes an active side conversation after the notification bridge reconnects', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('parent-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.resumeThread
      .mockResolvedValueOnce({
        model: 'gpt-5.6', modelProvider: 'codex', messages: [], inProgress: false,
        activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, subagents: [],
      })
      .mockResolvedValueOnce({
        model: 'gpt-5.6', modelProvider: 'codex', messages: [], inProgress: false,
        activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, subagents: [],
      })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('parent-thread')
    await state.loadMessages('parent-thread')
    await state.openSideConversation('parent-thread')
    state.startPolling()
    notificationHandler({
      method: 'turn/started',
      params: { threadId: 'side-thread-default', turn: { id: 'side-turn' } },
    })

    expect(state.isSideConversationInProgress.value).toBe(true)
    notificationHandler({ method: 'ready' })
    await flushMicrotasks()

    expect(gatewayMocks.getThreadSummary).toHaveBeenLastCalledWith('side-thread-default')
    expect(state.isSideConversationInProgress.value).toBe(false)
    state.stopPolling()
  })

  it('does not refresh a replacement side conversation from an older ready event', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    let resolvePendingRequests: (rows: unknown[]) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('parent-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.6', modelProvider: 'codex', messages: [], inProgress: false,
      activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, subagents: [],
    })
    gatewayMocks.startSideConversation
      .mockResolvedValueOnce({ threadId: 'side-a' })
      .mockResolvedValueOnce({ threadId: 'side-b' })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('parent-thread')
    await state.loadMessages('parent-thread')
    await state.openSideConversation('parent-thread')
    state.startPolling()
    await flushMicrotasks()
    gatewayMocks.getPendingServerRequests.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePendingRequests = resolve
    }))
    notificationHandler({ method: 'ready' })
    state.endSideConversation()
    await state.openSideConversation('parent-thread')
    resolvePendingRequests([])
    await flushMicrotasks()

    expect(state.sideConversationThreadId.value).toBe('side-b')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
    state.stopPolling()
  })

  it('rejects pending side requests before background cleanup', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-with-request' })

    const state = useDesktopState()
    state.startPolling()
    await state.openSideConversation('parent-thread')
    notificationHandler({
      method: 'server/request',
      params: {
        id: 31,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'side-with-request', turnId: 'turn-31', itemId: 'item-31' },
      },
    })

    state.discardSideConversationInBackground()
    await flushMicrotasks()

    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledWith(31, {
      error: { code: -32000, message: 'Side conversation closed' },
    })
    expect(gatewayMocks.discardSideConversationThreadInBackground).toHaveBeenCalledWith(
      'side-with-request',
      '',
    )
  })

  it('rejects discarded side requests restored from the bridge snapshot', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: 32,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'side-snapshot', turnId: 'turn-32', itemId: 'item-32' },
      }])
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-snapshot' })

    const state = useDesktopState()
    state.startPolling()
    await state.openSideConversation('parent-thread')
    state.discardSideConversationInBackground()
    notificationHandler({ method: 'ready' })
    await flushMicrotasks()

    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledWith(32, {
      error: { code: -32000, message: 'Side conversation closed' },
    })
    state.primeSelectedThread('side-snapshot')
    expect(state.selectedThreadServerRequests.value).toEqual([])
  })

  it('does not let an older bridge snapshot overwrite a realtime request', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    let resolveFirstSnapshot: (rows: unknown[]) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFirstSnapshot = resolve
      }))
      .mockResolvedValueOnce([{
        id: 34,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'current-thread', turnId: 'turn-34', itemId: 'item-34' },
      }])

    const state = useDesktopState()
    state.primeSelectedThread('current-thread')
    state.startPolling()
    notificationHandler({
      method: 'server/request',
      params: {
        id: 34,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'current-thread', turnId: 'turn-34', itemId: 'item-34' },
      },
    })
    resolveFirstSnapshot([])
    await flushMicrotasks()

    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(2)
    expect(state.selectedThreadServerRequests.value).toHaveLength(1)
    expect(state.selectedThreadServerRequests.value[0]?.id).toBe(34)
  })

  it('retries the bridge snapshot after two consecutive realtime conflicts', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    let retrySnapshot: () => void = () => {}
    let resolveFirstSnapshot: (rows: unknown[]) => void = () => {}
    let resolveSecondSnapshot: (rows: unknown[]) => void = () => {}
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') retrySnapshot = () => callback()
      return 1
    }) as typeof window.setTimeout)
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFirstSnapshot = resolve
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveSecondSnapshot = resolve
      }))
      .mockResolvedValueOnce([
        {
          id: 35,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: 'current-thread', turnId: 'turn-35', itemId: 'item-35' },
        },
        {
          id: 36,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: 'current-thread', turnId: 'turn-36', itemId: 'item-36' },
        },
        {
          id: 37,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: 'current-thread', turnId: 'turn-37', itemId: 'item-37' },
        },
      ])

    const state = useDesktopState()
    state.primeSelectedThread('current-thread')
    state.startPolling()
    notificationHandler({
      method: 'server/request',
      params: {
        id: 36,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'current-thread', turnId: 'turn-36', itemId: 'item-36' },
      },
    })
    resolveFirstSnapshot([])
    await flushMicrotasks()
    notificationHandler({
      method: 'server/request',
      params: {
        id: 37,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'current-thread', turnId: 'turn-37', itemId: 'item-37' },
      },
    })
    resolveSecondSnapshot([])
    await flushMicrotasks()
    retrySnapshot()
    await flushMicrotasks()

    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(3)
    expect(state.selectedThreadServerRequests.value.map((request) => request.id)).toEqual([35, 36, 37])
  })

  it('reuses the startup pending snapshot when ready arrives before it resolves', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    let resolveSnapshot: (rows: unknown[]) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSnapshot = resolve
    }))

    const state = useDesktopState()
    state.startPolling()
    notificationHandler({ method: 'ready' })

    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(1)
    resolveSnapshot([])
    await flushMicrotasks()
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(1)
    state.stopPolling()
  })

  it('does not schedule a snapshot retry after polling stops', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    let resolveFirstSnapshot: (rows: unknown[]) => void = () => {}
    let resolveSecondSnapshot: (rows: unknown[]) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFirstSnapshot = resolve
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveSecondSnapshot = resolve
      }))

    const state = useDesktopState()
    state.startPolling()
    notificationHandler({
      method: 'server/request',
      params: {
        id: 38,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'current-thread', turnId: 'turn-38', itemId: 'item-38' },
      },
    })
    resolveFirstSnapshot([])
    await flushMicrotasks()
    notificationHandler({
      method: 'server/request',
      params: {
        id: 39,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'current-thread', turnId: 'turn-39', itemId: 'item-39' },
      },
    })
    vi.mocked(window.setTimeout).mockClear()
    state.stopPolling()
    resolveSecondSnapshot([])
    await flushMicrotasks()

    expect(window.setTimeout).not.toHaveBeenCalled()
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(2)
  })

  it('waits for a pending turn/start before background cleanup', async () => {
    installTestWindow()
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-pending-turn' })
    let resolveTurnStart: (turnId: string) => void = () => {}
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise((resolve) => {
      resolveTurnStart = resolve
    }))

    const state = useDesktopState()
    await state.openSideConversation('parent-thread')
    const sendPromise = state.sendSideConversationMessage('question')
    await Promise.resolve()
    state.endSideConversation()

    expect(state.isSideConversationOpen.value).toBe(false)
    expect(gatewayMocks.discardSideConversationThreadInBackground).not.toHaveBeenCalled()
    resolveTurnStart('side-turn-id')
    await sendPromise
    await flushMicrotasks()

    expect(gatewayMocks.discardSideConversationThreadInBackground).toHaveBeenCalledWith(
      'side-pending-turn',
      'side-turn-id',
    )
  })

  it('does not restore a closed side conversation in a new state instance', async () => {
    installTestWindow()
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-not-restored' })

    const state = useDesktopState()
    await state.openSideConversation('parent-thread')
    state.endSideConversation()
    await flushMicrotasks()

    const reloadedState = useDesktopState()
    reloadedState.primeSelectedThread('parent-thread')

    expect(reloadedState.isSideConversationOpen.value).toBe(false)
    expect(reloadedState.sideConversationThreadId.value).toBe('')
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled()
  })

  it('saves without discarding a pending side turn on pagehide', async () => {
    installTestWindow()
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side-pagehide' })
    let resolveTurnStart: (turnId: string) => void = () => {}
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise((resolve) => {
      resolveTurnStart = resolve
    }))

    const state = useDesktopState()
    await state.openSideConversation('parent-thread')
    const sendPromise = state.sendSideConversationMessage('question')
    await Promise.resolve()
    state.saveSideConversation()
    expect(state.isSideConversationOpen.value).toBe(true)
    expect(state.sideConversationThreadId.value).toBe('side-pagehide')
    expect(gatewayMocks.discardSideConversationThreadOnPageHide).not.toHaveBeenCalled()
    resolveTurnStart('side-pagehide-turn')
    await sendPromise
  })

  it('ignores late notifications from every discarded side thread', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.startSideConversation
      .mockResolvedValueOnce({ threadId: 'side-a' })
      .mockResolvedValueOnce({ threadId: 'side-b' })
      .mockResolvedValueOnce({ threadId: 'side-current' })

    const state = useDesktopState()
    state.startPolling()
    await state.openSideConversation('parent-thread')
    state.discardSideConversationInBackground()
    await state.openSideConversation('parent-thread')
    state.discardSideConversationInBackground()
    await state.openSideConversation('parent-thread')

    notificationHandler({
      method: 'error',
      params: { threadId: 'side-a', message: 'late side error' },
    })
    notificationHandler({
      method: 'server/request',
      params: {
        id: 41,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'side-b', turnId: 'turn-b', itemId: 'item-b' },
      },
    })
    state.primeSelectedThread('side-b')

    expect(state.error.value).toBe('')
    expect(state.sideConversationError.value).toBe('')
    expect(state.selectedThreadServerRequests.value).toEqual([])
    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledWith(41, {
      error: { code: -32000, message: 'Side conversation closed' },
    })
  })
})

describe('fork from response', () => {
  it('reports an unavailable selected turn without copying the whole thread', async () => {
    installTestWindow()
    gatewayMocks.forkThread.mockRejectedValueOnce(new Error('Selected turn not found'))
    const state = useDesktopState()
    expect(await state.forkThreadFromTurn('source', 'missing')).toBe('')
    expect(gatewayMocks.forkThread).toHaveBeenCalledExactlyOnceWith('source', { lastTurnId: 'missing' })
    expect(gatewayMocks.getOlderThreadMessages).not.toHaveBeenCalled()
    expect(state.error.value).toContain('Selected turn not found')
  })

  it('archives a failed fork without selecting or publishing its full history', async () => {
    installTestWindow()
    gatewayMocks.getThreadDetail.mockResolvedValue({ messages: [], inProgress: false, activeTurnId: '', turnIndexByTurnId: { selected: 0, latest: 2 } })
    gatewayMocks.forkThread.mockResolvedValue({ threadId: 'incomplete', cwd: '/tmp', model: 'gpt-5.5', messages: [] })
    gatewayMocks.archiveThread.mockResolvedValue(undefined)
    const state = useDesktopState()
    state.primeSelectedThread('source')
    expect(await state.forkThreadFromTurn('source', 'selected')).toBe('')
    expect(gatewayMocks.archiveThread).toHaveBeenCalledWith('incomplete')
    expect(gatewayMocks.renameThread).not.toHaveBeenCalled()
    expect(state.selectedThreadId.value).toBe('source')
    expect(state.projectGroups.value.flatMap((group) => group.threads).some((row) => row.id === 'incomplete')).toBe(false)
    expect(state.error.value).toContain('not trimmed')
  })

  it('uses the selected turn id when recent and full turn indices differ', async () => {
    installTestWindow()
    const message = (turnId: string, turnIndex: number) => ({ id: `${turnId}-reply`, role: 'assistant' as const, text: turnId, turnId, turnIndex })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.5', modelProvider: 'codex', messages: [message('turn-16', 6), message('turn-19', 9)], inProgress: false, activeTurnId: '', hasMoreOlder: true, turnIndexByTurnId: { 'turn-16': 6, 'turn-19': 9 } })
    gatewayMocks.getThreadDetail.mockImplementation(async (threadId: string) => {
      const lookup = threadId === 'forked-thread' ? { 'turn-16': 16 } : { 'turn-19': 19 }
      return { model: 'gpt-5.5', modelProvider: 'codex', messages: [message('turn-16', 16)], inProgress: false, activeTurnId: '', hasMoreOlder: true, turnIndexByTurnId: lookup }
    })
    gatewayMocks.getOlderThreadMessages.mockResolvedValue({ messages: [message('turn-16', 16)], inProgress: false, activeTurnId: '', hasMoreOlder: false, startTurnIndex: 16, turnIndexByTurnId: { 'turn-16': 16 } })
    gatewayMocks.forkThread.mockResolvedValue({ threadId: 'forked-thread', cwd: '/tmp/project', model: 'gpt-5.5', messages: [message('turn-19', 19)] })
    gatewayMocks.rollbackThread.mockResolvedValue([message('turn-16', 16)])
    gatewayMocks.renameThread.mockResolvedValue(undefined)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })

    const state = useDesktopState()
    await state.loadMessages('source-thread')
    const forkedId = await state.forkThreadFromTurn('source-thread', 'turn-16')

    expect(forkedId).toBe('forked-thread')
    expect(gatewayMocks.forkThread).toHaveBeenCalledExactlyOnceWith('source-thread', { lastTurnId: 'turn-16' })
    expect(gatewayMocks.getOlderThreadMessages).not.toHaveBeenCalled()
    expect(gatewayMocks.rollbackThread).not.toHaveBeenCalled()
    expect(state.selectedThreadId.value).toBe('forked-thread')
    expect(state.messages.value.at(-1)?.turnId).toBe('turn-16')
  })
})

describe('shared manual models', () => {
  let saved: string[]
  beforeEach(() => {
    installTestWindow()
    saved = []
    gatewayMocks.getManualModelIds.mockImplementation(async () => [...saved])
    gatewayMocks.saveManualModelId.mockImplementation(async (id: string, remove: boolean) => {
      saved = remove ? saved.filter((value) => value !== id) : [...new Set([...saved, id.trim()])]
      return [...saved]
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'auto-model', providerId: 'provider-a', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['auto-model'])
  })

  it('restores server models and their selection after reload and shares them with other providers', async () => {
    const state = useDesktopState()
    await state.refreshAncillaryState()
    await state.addManualModel('vendor/model', '')
    expect(state.selectedModelId.value).toBe('vendor/model')
    const reloaded = useDesktopState()
    await reloaded.refreshAncillaryState()
    expect(reloaded.selectedModelId.value).toBe('vendor/model')
    expect(reloaded.availableModelIds.value).toEqual(['auto-model', 'vendor/model'])
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'other-model', providerId: 'provider-b', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['other-model'])
    await reloaded.refreshAncillaryState({ providerChanged: true })
    expect(reloaded.availableModelIds.value).toEqual(['other-model', 'vendor/model'])
    expect(reloaded.removableModelIds.value).toEqual(['vendor/model'])
  })

  it('protects an automatic model when it also has a manual record', async () => {
    const state = useDesktopState()
    await state.refreshAncillaryState()
    await state.addManualModel('vendor/model', '')
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['auto-model', 'vendor/model'])
    await state.refreshAncillaryState()
    expect(state.availableModelIds.value).toEqual(['auto-model', 'vendor/model'])
    expect(state.removableModelIds.value).toEqual([])
    gatewayMocks.saveManualModelId.mockClear()
    await state.removeManualModel('vendor/model')
    expect(gatewayMocks.saveManualModelId).not.toHaveBeenCalled()
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['auto-model'])
    await state.refreshAncillaryState()
    expect(state.removableModelIds.value).toEqual(['vendor/model'])
  })

  it.each(['provider-a', 'codex'])('preserves the saved %s selection when the manual catalog fails to load', async (providerId) => {
    const contextId = `__new-thread-provider__::account-a::${providerId}`
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({ [contextId]: 'vendor/model' }),
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'auto-model', providerId, reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getManualModelIds.mockRejectedValueOnce(new Error('Manual catalog unavailable'))
    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    await state.refreshAncillaryState()
    expect(state.selectedModelId.value).toBe('vendor/model')
    expect(state.availableModelIds.value).toEqual(['auto-model', 'vendor/model'])
    expect(state.manualModelsError.value).toBe('Failed to load manual models')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')[contextId]).toBe('vendor/model')

    saved = ['vendor/model']
    await state.refreshAncillaryState()
    expect(state.selectedModelId.value).toBe('vendor/model')
    expect(state.removableModelIds.value).toEqual(['vendor/model'])
    expect(state.manualModelsError.value).toBe('')

    saved = []
    await state.refreshAncillaryState()
    expect(state.selectedModelId.value).toBe('auto-model')
    expect(state.availableModelIds.value).toEqual(['auto-model'])
  })

  it.each([{ remaining: [] }, { remaining: ['remaining-model'] }])('does not use a historical provider catalog for the runtime draft after deletion (remaining=$remaining)', async ({ remaining }) => {
    saved = ['vendor/model', ...remaining]
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'history-model', modelProvider: 'provider-b', messages: [], inProgress: false,
      activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    gatewayMocks.getAvailableModelIds.mockImplementation(async (options) => (
      options.providerId === 'provider-b' ? ['history-model'] : ['auto-model']
    ))
    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    await state.refreshAncillaryState()
    state.setSelectedModelIdForThread('', 'vendor/model')
    await state.selectThread('history')
    await state.refreshAncillaryState()
    expect(state.availableModelIds.value).toContain('history-model')
    await state.removeManualModel('vendor/model')
    expect(state.readModelIdForThread('')).toBe('auto-model')
    expect(state.selectedModelId.value).toBe('history-model')
    expect(state.readModelIdForThread('history')).toBe('history-model')
    state.stopPolling()
  })

  it('removes a new-chat default without changing an existing thread model', async () => {
    const state = useDesktopState()
    await state.refreshAncillaryState()
    await state.addManualModel('vendor/model', '')
    state.setSelectedModelIdForThread('existing', 'vendor/model')
    await state.removeManualModel('vendor/model')
    expect(state.availableModelIds.value).toEqual(['auto-model'])
    expect(state.selectableModelIds.value).toEqual(['auto-model'])
    expect(state.selectedModelId.value).toBe('auto-model')
    expect(state.readModelIdForThread('existing')).toBe('vendor/model')
    state.primeSelectedThread('existing')
    expect(state.selectedModelId.value).toBe('vendor/model')
    expect(state.availableModelIds.value).toContain('vendor/model')
    expect(state.selectableModelIds.value).not.toContain('vendor/model')
    expect(state.removableModelIds.value).toEqual([])
  })

  it('removes an active thread model from the menu while preserving its selection after refresh and reload', async () => {
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'vendor/model', modelProvider: 'provider-a', messages: [], inProgress: false,
      activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    const state = useDesktopState()
    await state.refreshAncillaryState()
    state.primeSelectedThread('existing')
    await state.addManualModel('vendor/model', 'existing')
    await state.removeManualModel('vendor/model')
    expect(state.selectedModelId.value).toBe('vendor/model')
    expect(state.availableModelIds.value).toContain('vendor/model')
    expect(state.selectableModelIds.value).toEqual(['auto-model'])
    expect(state.removableModelIds.value).toEqual([])
    await state.refreshAncillaryState()
    expect(state.selectedModelId.value).toBe('vendor/model')
    expect(state.selectableModelIds.value).toEqual(['auto-model'])

    const reloaded = useDesktopState()
    reloaded.primeSelectedThread('existing')
    await reloaded.loadMessages('existing')
    await reloaded.refreshAncillaryState()
    expect(reloaded.selectedModelId.value).toBe('vendor/model')
    expect(reloaded.selectableModelIds.value).toEqual(['auto-model'])
    await reloaded.addManualModel('vendor/model', 'existing')
    expect(reloaded.selectableModelIds.value).toEqual(['auto-model', 'vendor/model'])
  })

  it('selects a model added through the home composer context and resets that draft on deletion', async () => {
    const state = useDesktopState()
    await state.refreshAncillaryState()
    await state.addManualModel('vendor/model', '__new-thread__')
    expect(state.selectedModelId.value).toBe('vendor/model')
    await state.removeManualModel('vendor/model')
    expect(state.readModelIdForThread('__new-thread__')).toBe('auto-model')
    expect(state.selectableModelIds.value).toEqual(['auto-model'])
  })

  it('returns to the recommendation after deletion without saving it as a manual choice', async () => {
    let recommended = 'second'
    gatewayMocks.getAvailableModelIds.mockImplementation(async ({ onModelCatalog }) => {
      const ids = ['first', 'second']
      onModelCatalog(ids.map(id => ({ id, isDefault: id === recommended, supportedReasoningEfforts: [] })))
      return ids
    })
    const state = useDesktopState()
    await state.refreshAncillaryState()
    await state.addManualModel('vendor/custom', '')
    await state.removeManualModel('vendor/custom')
    expect(state.readModelIdForThread('')).toBe('second')
    recommended = 'first'
    await state.refreshAncillaryState()
    expect(state.readModelIdForThread('')).toBe('first')
  })

  it('adds to the side conversation without changing its parent and preserves the side model after removal', async () => {
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'auto-model', modelProvider: 'provider-a', messages: [], inProgress: false,
      activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    const state = useDesktopState()
    await state.refreshAncillaryState()
    state.primeSelectedThread('parent')
    state.setSelectedModelIdForThread('parent', 'auto-model')
    await state.openSideConversation('parent')
    await state.addManualModel('side-model', state.sideConversationThreadId.value)
    expect(state.sideConversationModelId.value).toBe('side-model')
    expect(state.selectedModelId.value).toBe('auto-model')
    expect(state.selectableModelIds.value).toContain('side-model')
    await state.removeManualModel('side-model')
    expect(state.selectableModelIds.value).not.toContain('side-model')
    await state.refreshAncillaryState()
    expect(state.sideConversationModelId.value).toBe('side-model')
    expect(state.availableModelIds.value).toContain('side-model')
    expect(state.selectableModelIds.value).toEqual(['auto-model'])
    expect(state.removableModelIds.value).toEqual([])
  })

  it('keeps the list and selection intact when saving fails', async () => {
    const state = useDesktopState()
    await state.refreshAncillaryState()
    gatewayMocks.saveManualModelId.mockRejectedValueOnce(new Error('Failed to save manual models'))
    await expect(state.addManualModel('new-model', '')).rejects.toThrow('Failed to save manual models')
    expect(state.availableModelIds.value).toEqual(['auto-model'])
    expect(state.selectableModelIds.value).toEqual(['auto-model'])
    expect(state.selectedModelId.value).toBe('auto-model')
    expect(state.isSavingManualModel.value).toBe(false)
    expect(state.manualModelsError.value).toBe('Failed to save manual models')
  })

  it('keeps a manual model in the menu and selected when deletion fails', async () => {
    const state = useDesktopState()
    await state.refreshAncillaryState()
    await state.addManualModel('vendor/model', '')
    gatewayMocks.saveManualModelId.mockRejectedValueOnce(new Error('Failed to save manual models'))
    await state.removeManualModel('vendor/model')
    expect(state.selectableModelIds.value).toEqual(['auto-model', 'vendor/model'])
    expect(state.selectedModelId.value).toBe('vendor/model')
    expect(state.removableModelIds.value).toEqual(['vendor/model'])
    expect(state.manualModelsError.value).toBe('Failed to save manual models')
  })

  it('loads manual models even when Codex config discovery fails', async () => {
    saved = ['vendor/model']
    gatewayMocks.getCurrentModelConfig.mockRejectedValue(new Error('Codex unavailable'))
    const state = useDesktopState()
    await state.refreshAncillaryState()
    expect(state.availableModelIds.value).toEqual(['vendor/model'])
  })

  it('ignores an older in-flight read after saving a model', async () => {
    let finish!: (value: string[]) => void
    gatewayMocks.getManualModelIds.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const state = useDesktopState()
    const refresh = state.refreshAncillaryState()
    await flushMicrotasks()
    await state.addManualModel('vendor/model', '')
    finish([])
    await refresh
    expect(state.availableModelIds.value).toContain('vendor/model')
    expect(state.removableModelIds.value).toEqual(['vendor/model'])
  })

  it('keeps the last automatic catalog on failure and clears it when switching providers', async () => {
    saved = ['vendor/model']
    const state = useDesktopState()
    await state.refreshAncillaryState()
    gatewayMocks.getAvailableModelIds.mockRejectedValue(new Error('Provider unavailable'))
    await state.refreshAncillaryState()
    expect(state.availableModelIds.value).toEqual(['auto-model', 'vendor/model'])
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: '', providerId: 'provider-b', reasoningEffort: 'medium', speedMode: 'standard' })
    await state.refreshAncillaryState({ providerChanged: true })
    expect(state.availableModelIds.value).not.toContain('auto-model')
    expect(state.availableModelIds.value).toContain('vendor/model')
  })
})

describe('provider model selection', () => {
  it('uses the provider restored during a pending config read without issuing another config request', async () => {
    installTestWindow()
    const config = { model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' }
    let finishConfig!: (value: typeof config) => void
    gatewayMocks.getCurrentModelConfig.mockResolvedValueOnce(config)
      .mockImplementationOnce(() => new Promise(resolve => { finishConfig = resolve }))
    gatewayMocks.getAvailableModelIds.mockImplementation((options) => Promise.resolve(options.providerId === 'opencode-zen' ? ['big-pickle'] : ['gpt-5.5']))
    const state = useDesktopState()
    state.primeSelectedThread('other')
    await state.refreshAncillaryState({ includeProviderModels: true })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: 'big-pickle', modelProvider: 'opencode-zen', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    await state.selectThread('zen-thread')
    expect(gatewayMocks.getCurrentModelConfig).toHaveBeenCalledTimes(2)
    finishConfig(config)
    await flushMicrotasks()
    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledTimes(2)
    expect(state.availableModelIds.value).toEqual(['big-pickle'])
    state.stopPolling()
  })

  it.each(['completed', 'pending'] as const)('corrects the direct thread catalog when body arrives after a %s runtime catalog', async (catalogState) => {
    installTestWindow()
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    let finishCatalog!: (models: string[]) => void
    gatewayMocks.getAvailableModelIds.mockImplementation((options) => {
      if (options.providerId === 'opencode-zen') return Promise.resolve(['big-pickle', 'zen-model'])
      return catalogState === 'pending'
        ? new Promise(resolve => { finishCatalog = resolve }) : Promise.resolve(['gpt-5.5'])
    })
    let finishBody!: (value: unknown) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finishBody = resolve }))
    const state = useDesktopState()
    state.primeSelectedThread('zen-thread')
    const body = state.ensureThreadMessagesLoaded('zen-thread')
    const catalog = state.refreshAncillaryState({ includeProviderModels: true })
    await flushMicrotasks()
    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledTimes(1)
    if (catalogState === 'completed') await catalog
    finishBody({ model: 'big-pickle', modelProvider: 'opencode-zen', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    await body
    await flushMicrotasks()
    expect(state.availableModelIds.value).toEqual(['big-pickle', 'zen-model'])
    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledTimes(2)
    if (catalogState === 'pending') finishCatalog(['gpt-5.5'])
    await catalog
    expect(state.availableModelIds.value).toEqual(['big-pickle', 'zen-model'])
    expect(state.selectedModelId.value).toBe('big-pickle')
    state.stopPolling()
  })

  it('does not refresh the current catalog when another thread body finishes after navigation', async () => {
    installTestWindow()
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])
    let finishBody!: (value: unknown) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finishBody = resolve }))
    const state = useDesktopState()
    state.primeSelectedThread('zen-thread')
    const body = state.ensureThreadMessagesLoaded('zen-thread')
    await state.refreshAncillaryState({ includeProviderModels: true })
    state.primeSelectedThread('other')
    finishBody({ model: 'big-pickle', modelProvider: 'opencode-zen', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    await body
    expect(state.selectedThreadId.value).toBe('other')
    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledTimes(1)
    state.stopPolling()
  })

  it('ignores global selected-model localStorage when OpenCode Zen is the active provider', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread__': 'gpt-5.5',
      }),
      'codex-web-local.selected-model-id.v1': 'gpt-5.5',
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'opencode-zen',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledWith(expect.objectContaining({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'opencode-zen',
    }))
    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.readModelIdForThread('').trim()).toBe('big-pickle')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::__default__::opencode-zen': 'big-pickle',
    })
    expect(window.localStorage.getItem('codex-web-local.selected-model-id.v1')).toBe(null)
  })

  it('restores a valid provider-scoped OpenCode Zen selected model from localStorage', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::__default__::opencode-zen': 'ring-2.6-1t-free',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'opencode-zen',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('ring-2.6-1t-free')
    expect(state.readModelIdForThread('').trim()).toBe('ring-2.6-1t-free')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::__default__::opencode-zen': 'ring-2.6-1t-free',
    })
  })

  it('stores the new-thread Codex model in a provider-scoped slot', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::__default__::openrouter-free': 'openrouter/free',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue([
      'gpt-5.5',
      'gpt-5.4-mini',
    ])

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.readModelIdForThread('').trim()).toBe('gpt-5.5')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::__default__::openrouter-free': 'openrouter/free',
      '__new-thread-provider__::__default__::codex': 'gpt-5.5',
    })
  })

  it('uses only the upstream visible catalog for a provider requiring OpenAI auth', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::__default__::codex-local-access': 'gpt-5.6-sol',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-sol',
      providerId: 'codex_local_access',
      upstreamCatalogProviderIds: ['codex_local_access'],
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.6', 'gpt-5.6-mini'])

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledWith(expect.objectContaining({
      includeProviderModels: false,
      requireProviderModels: false,
      providerId: undefined,
    }))
    expect(state.availableModelIds.value).toEqual(['gpt-5.6', 'gpt-5.6-mini'])
    expect(state.availableModelIds.value).not.toContain('gpt-5.6-sol')
    expect(state.selectedModelId.value).toBe('gpt-5.6')
  })

  it('restores new-chat model and Thinking defaults for the active account', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::account-a::codex': 'gpt-5.6',
      }),
      'codex-web-local.selected-reasoning-effort-by-context.v1': JSON.stringify({
        '__new-thread-provider__::account-a::codex': 'ultra',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5', 'gpt-5.6'])

    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.6')
    expect(state.selectedReasoningEffort.value).toBe('ultra')
    expect(state.readModelIdForThread('')).toBe('gpt-5.6')
  })

  it('prefers the account provider model over a valid legacy new-chat model', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread__': 'gpt-5.5',
        '__new-thread-provider__::account-a::codex': 'gpt-5.6',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5', 'gpt-5.6'])
    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.selectedModelId.value).toBe('gpt-5.6')
    expect(state.readModelIdForThread('')).toBe('gpt-5.6')
  })

  it('keeps new-chat model and Thinking selections across reload with legacy effort state', async () => {
    installTestWindow({
      'codex-web-local.selected-reasoning-effort-by-context.v1': JSON.stringify({ '__new-thread__': 'medium' }),
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5', 'gpt-5.6'])
    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    await state.refreshAncillaryState()
    state.setSelectedModelIdForThread('__new-thread__', 'gpt-5.6')
    state.setSelectedReasoningEffort('ultra')

    const reloaded = useDesktopState()
    reloaded.setActiveAccountStorageId('account-a')
    await reloaded.refreshAncillaryState()
    expect(reloaded.selectedModelId.value).toBe('gpt-5.6')
    expect(reloaded.selectedReasoningEffort.value).toBe('ultra')
  })

  it.each(['empty', 'failed'])('retains saved provider preferences when the catalog is %s on reload', async (catalog) => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({ '__new-thread-provider__::account-a::custom': 'chosen-model' }),
      'codex-web-local.selected-reasoning-effort-by-context.v1': JSON.stringify({ '__new-thread-provider__::account-a::custom': 'ultra' }),
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'configured-model', providerId: 'custom', reasoningEffort: 'medium', speedMode: 'standard' })
    if (catalog === 'empty') gatewayMocks.getAvailableModelIds.mockResolvedValue([])
    else gatewayMocks.getAvailableModelIds.mockRejectedValue(new Error('model catalog temporarily unavailable'))
    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    await state.refreshAncillaryState()
    expect(state.selectedModelId.value).toBe('chosen-model')
    expect(state.selectedReasoningEffort.value).toBe('ultra')
    expect(state.availableModelIds.value).toContain('chosen-model')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1')!))
      .toEqual({ '__new-thread-provider__::account-a::custom': 'chosen-model' })
    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledTimes(1)
  })

  it('keeps an existing thread model absent from the refreshed visible catalog', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({ 'existing-thread': 'persisted-model' }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])
    const state = useDesktopState()
    state.primeSelectedThread('existing-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.selectedModelId.value).toBe('persisted-model')
    expect(state.readModelIdForThread('existing-thread')).toBe('persisted-model')
    expect(state.availableModelIds.value).toEqual(['gpt-5.5', 'persisted-model'])
  })

  it.each([false, true])('limits configuration-only provider fallback when providerChanged is %s', async (providerChanged) => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'configured-only', providerId: 'custom', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['listed-model'])
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true, providerChanged })
    expect(state.selectedModelId.value).toBe(providerChanged ? 'listed-model' : 'configured-only')
    expect(state.availableModelIds.value).toEqual(providerChanged ? ['listed-model'] : ['listed-model', 'configured-only'])
  })

  it('uses account defaults for an existing thread with no explicit selection, including on send', async () => {
    installTestWindow({
      'codex-web-local.selected-reasoning-effort-by-context.v1': JSON.stringify({
        '__new-thread-provider__::account-a::codex': 'ultra',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'high',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5'])
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: '',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('existing-thread-turn')

    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    state.primeSelectedThread('existing-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedReasoningEffort.value).toBe('ultra')
    expect(state.readModelIdForThread('existing-thread')).toBe('gpt-5.5')
    await state.updateSelectedSpeedMode('fast')
    await state.sendMessageToSelectedThread('question')
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith(
      'existing-thread',
      'question',
      [],
      'gpt-5.5',
      'ultra',
      undefined,
      [],
      'default',
      'fast',
    )
  })

  it('resolves the same catalog defaults without pinning the first supported effort', async () => {
    installTestWindow()
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: '', providerId: '', reasoningEffort: '', speedMode: 'standard' })
    let recommended = ''
    gatewayMocks.getAvailableModelIds.mockImplementation(async ({ onModelCatalog }) => {
      onModelCatalog([{ id: 'recommended', isDefault: true, defaultReasoningEffort: recommended, supportedReasoningEfforts: ['low', 'high', 'xhigh'] }])
      return ['first', 'recommended']
    })
    const state = useDesktopState()
    state.primeSelectedThread('existing')
    await state.refreshAncillaryState()
    expect(state.readModelSelection('existing')).toEqual({ model: 'recommended', effort: 'high' })
    expect(state.readModelSelection('existing')).toEqual(state.readModelSelection('__new-thread__'))
    gatewayMocks.getAvailableModelIds.mockResolvedValueOnce([])
    await state.refreshAncillaryState()
    expect(state.readModelSelection('existing')).toEqual({ model: 'recommended', effort: 'high' })
    recommended = 'xhigh'
    await state.refreshAncillaryState()
    expect(state.selectedReasoningEffort.value).toBe('xhigh')
    state.setSelectedReasoningEffort('low')
    await state.refreshAncillaryState()
    expect(state.selectedReasoningEffort.value).toBe('low')
    expect(state.readModelSelection('').effort).toBe('xhigh')
  })

  it('keeps configured defaults above a low catalog recommendation in the main and side composers', async () => {
    installTestWindow()
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'configured', providerId: '', reasoningEffort: 'high', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockImplementation(async ({ onModelCatalog }) => {
      onModelCatalog([
        { id: 'other', isDefault: true, supportedReasoningEfforts: ['low'] },
        { id: 'configured', defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'high'] },
      ])
      return ['other', 'configured']
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '', modelProvider: '', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    gatewayMocks.startSideConversation.mockResolvedValue({ threadId: 'side' })
    const state = useDesktopState()
    state.primeSelectedThread('parent')
    await state.refreshAncillaryState()
    await state.openSideConversation('parent')
    expect(state.readModelSelection('')).toEqual({ model: 'configured', effort: 'high' })
    expect(state.sideConversationModelId.value).toBe('configured')
    expect(state.sideConversationReasoningEffort.value).toBe('high')
    state.setSideConversationReasoningEffort('low')
    expect(state.sideConversationReasoningEffort.value).toBe('low')
    expect(state.selectedReasoningEffort.value).toBe('high')
  })

  it('updates the new-chat Thinking display when the active account changes', () => {
    installTestWindow({
      'codex-web-local.selected-reasoning-effort-by-context.v1': JSON.stringify({
        '__new-thread-provider__::account-a::codex': 'low',
        '__new-thread-provider__::account-b::codex': 'ultra',
      }),
    })

    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    expect(state.selectedReasoningEffort.value).toBe('low')
    state.setActiveAccountStorageId('account-b')

    expect(state.selectedReasoningEffort.value).toBe('ultra')
  })

  it('ignores a late model preference response from the previous account', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    type ModelConfig = { model: string, providerId: string, reasoningEffort: 'high', speedMode: 'standard' }
    let resolveAccountA: (config: ModelConfig) => void = () => {}
    let markAccountAStarted: () => void = () => {}
    const accountAStarted = new Promise<void>((resolve) => { markAccountAStarted = resolve })
    gatewayMocks.getCurrentModelConfig
      .mockImplementationOnce(() => new Promise<ModelConfig>((resolve) => {
        resolveAccountA = resolve
        markAccountAStarted()
      }))
      .mockResolvedValueOnce({
        model: 'gpt-5.6',
        providerId: '',
        reasoningEffort: 'high',
        speedMode: 'standard',
      })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.6'])

    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    const accountARefresh = state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await accountAStarted
    state.setActiveAccountStorageId('account-b')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    resolveAccountA({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'high',
      speedMode: 'standard',
    })
    await accountARefresh

    expect(state.selectedModelId.value).toBe('gpt-5.6')
    expect(state.readModelIdForThread('')).toBe('gpt-5.6')
  })

  it('selects concrete catalog defaults without pinning them over future recommendations', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: '', providerId: '', reasoningEffort: '', speedMode: 'standard',
    })
    let recommended = 'second'
    gatewayMocks.getAvailableModelIds.mockImplementation(async ({ onModelCatalog }) => {
      onModelCatalog([
        { id: 'first', isDefault: recommended === 'first', defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'medium'] },
        { id: 'second', isDefault: recommended === 'second', defaultReasoningEffort: 'high', supportedReasoningEfforts: ['medium', 'high'] },
      ])
      return ['first', 'second']
    })
    const state = useDesktopState()
    const refresh = () => state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await refresh()
    expect(state.readModelIdForThread('__new-thread__')).toBe('second')
    expect(state.selectedReasoningEffort.value).toBe('high')
    recommended = 'first'
    await refresh()
    expect(state.selectedModelId.value).toBe('first')
    expect(state.selectedReasoningEffort.value).toBe('low')
    state.setSelectedModelIdForThread('__new-thread__', 'second')
    expect(state.selectedReasoningEffort.value).toBe('high')
    state.setSelectedReasoningEffort('medium')
    await refresh()
    expect(state.readModelIdForThread('')).toBe('second')
    expect(state.selectedReasoningEffort.value).toBe('medium')
  })

  it('keeps the Max reasoning effort reported for GPT-5.6', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6',
      providerId: '',
      reasoningEffort: 'max',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.6'])

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedReasoningEffort.value).toBe('max')
  })

  it('keeps the selected Thinking value when the refreshed model catalog omits it', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6',
      providerId: '',
      reasoningEffort: 'max',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockImplementation(async (options: {
      onModelCatalog?: (models: Array<{ id: string; supportedReasoningEfforts: string[] }>) => void
    }) => {
      options.onModelCatalog?.([
        { id: 'gpt-5.6', supportedReasoningEfforts: ['medium', 'high', 'xhigh', 'max', 'ultra'] },
        { id: 'gpt-5.5', supportedReasoningEfforts: ['medium', 'high', 'xhigh'] },
      ])
      return ['gpt-5.6', 'gpt-5.5']
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.setSelectedModelId('gpt-5.5')

    expect(state.selectedReasoningEffort.value).toBe('max')
    expect(state.availableModelReasoningEfforts.value['gpt-5.5']).toContain('max')
  })

  it('drops stale non-Codex selected models from the Codex model list', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::__default__::codex': 'big-pickle',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue([
      'gpt-5.5',
      'gpt-5.4-mini',
    ])

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.availableModelIds.value).toEqual([
      'gpt-5.5',
      'gpt-5.4-mini',
    ])
    expect(state.availableModelIds.value).not.toContain('big-pickle')
    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.readModelIdForThread('').trim()).toBe('gpt-5.5')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::__default__::codex': 'gpt-5.5',
    })
  })

  it('keeps an existing OpenCode Zen thread locked to Zen models after Codex auth becomes active', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('legacy-zen-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockImplementation(async (options?: { providerId?: string }) => {
      if (options?.providerId === 'opencode-zen') {
        return ['big-pickle', 'ring-2.6-1t-free']
      }
      return ['gpt-5.5', 'gpt-5.4-mini']
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4-mini',
      modelProvider: 'opencode_zen',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('legacy-zen-thread')
    await state.loadMessages('legacy-zen-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModelIds).toHaveBeenLastCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'opencode-zen',
      onModelCatalog: expect.any(Function),
    })
    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.readModelIdForThread('legacy-zen-thread')).toBe('big-pickle')
    expect(state.readModelIdForThread('')).toBe('gpt-5.4-mini')
  })

  it('loads provider models for a selected provider-backed thread during scheduled refreshes', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('legacy-zen-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockImplementation(async (options?: { providerId?: string }) => {
      if (options?.providerId === 'opencode-zen') {
        return ['big-pickle', 'ring-2.6-1t-free']
      }
      return ['gpt-5.5', 'gpt-5.4-mini']
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4-mini',
      modelProvider: 'opencode_zen',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('legacy-zen-thread')
    await state.loadMessages('legacy-zen-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))

    expect(gatewayMocks.getAvailableModelIds).toHaveBeenLastCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'opencode-zen',
      onModelCatalog: expect.any(Function),
    })
    expect(state.availableModelIds.value).toEqual(['big-pickle', 'ring-2.6-1t-free'])
    expect(state.selectedModelId.value).toBe('big-pickle')
  })

  it('does not overwrite the runtime provider default while browsing a different provider thread', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::account-a::codex': 'gpt-5.6',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.4-mini', providerId: '', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['big-pickle'])
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'big-pickle', modelProvider: 'opencode-zen', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    const state = useDesktopState()
    state.setActiveAccountStorageId('account-a')
    state.primeSelectedThread('zen-thread')
    await state.loadMessages('zen-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.readModelIdForThread('')).toBe('gpt-5.6')
    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.availableModelIds.value).toEqual(['big-pickle'])
  })

  it('captures the active provider when creating a new thread', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5', 'gpt-5.4-mini'])
    gatewayMocks.startThread.mockResolvedValue({
      threadId: 'codex-thread',
      model: 'gpt-5.5',
      modelProvider: 'openai',
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          text: 'Hi.',
          messageType: 'agentMessage',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.sendMessageToNewThread('hi', '/tmp/project')

    expect(gatewayMocks.startThread).toHaveBeenCalledWith('/tmp/project', 'gpt-5.5')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
      'codex-thread',
      'hi',
      [],
      'gpt-5.5',
      'medium',
      undefined,
      [],
      'default',
      'standard',
    )
    expect(state.readModelIdForThread('codex-thread')).toBe('gpt-5.5')
    expect(state.messages.value.some((message) => (
      message.role === 'user' &&
      message.text === 'hi' &&
      message.messageType === 'userMessage.optimistic'
    ))).toBe(true)

    const modelConfigCallsBeforeLoad = gatewayMocks.getCurrentModelConfig.mock.calls.length
    const availableModelCallsBeforeLoad = gatewayMocks.getAvailableModelIds.mock.calls.length
    await state.loadMessages('codex-thread')
    expect(gatewayMocks.getCurrentModelConfig).toHaveBeenCalledTimes(modelConfigCallsBeforeLoad)
    expect(gatewayMocks.getAvailableModelIds).toHaveBeenCalledTimes(availableModelCallsBeforeLoad)
    expect(state.messages.value.map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:hi',
      'assistant:Hi.',
    ])
  })

  it('refreshes a loaded optimistic thread when completion events arrive', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5', 'gpt-5.4-mini'])
    gatewayMocks.startThread.mockResolvedValue({
      threadId: 'mini-thread',
      model: 'gpt-5.4-mini',
      modelProvider: 'openai',
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.4-mini',
      modelProvider: 'openai',
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'hi',
          messageType: 'userMessage',
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          text: 'Hi.',
          messageType: 'agentMessage',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.sendMessageToNewThread('hi', '/tmp/project')
      state.startPolling()
      expect(notificationHandler).toBeDefined()
      notificationHandler!({
        method: 'turn/completed',
        params: {
          threadId: 'mini-thread',
          turn: { id: 'turn-1', status: 'completed' },
        },
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('mini-thread')
      expect(state.messages.value.map((message) => `${message.role}:${message.text}`)).toEqual([
        'user:hi',
        'system:Worked for <1s',
        'assistant:Hi.',
      ])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('surfaces selected thread load failures and still refreshes models', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.5', 'gpt-5.4-mini'])
    gatewayMocks.resumeThread.mockRejectedValue(new Error('thread not found'))

    const state = useDesktopState()
    state.primeSelectedThread('missing-thread')
    await state.refreshAll({
      includeSelectedThreadMessages: true,
      awaitAncillaryRefreshes: true,
    })

    expect(state.selectedLiveOverlay.value?.errorText).toContain('thread not found')
    expect(state.availableModelIds.value).toEqual(['gpt-5.5', 'gpt-5.4-mini'])
    expect(state.selectedModelId.value).toBe('gpt-5.5')

    await state.ensureThreadMessagesLoaded('missing-thread', { silent: true })
    await state.loadMessages('missing-thread')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
  })
})

describe('findAdjacentThreadId', () => {
  it('selects the next thread after the archived thread', () => {
    const threads = [
      thread('first-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
      thread('next-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('next-thread')
  })

  it('falls back to the previous thread when the last thread is archived', () => {
    const threads = [
      thread('previous-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('previous-thread')
  })

  it('returns no fallback when there is no adjacent thread', () => {
    expect(findAdjacentThreadId([thread('selected-thread', '/tmp/project')], 'selected-thread')).toBe('')
  })
})

describe('atomic queue edits', () => {
  const message = (id: string) => ({ id, text: id, imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' })

  it('clears only the deleted queue and discards a late queue mutation response', async () => {
    gatewayMocks.getThreadQueueState.mockResolvedValue({ 'thread-1': [message('a'), message('b')], other: [message('keep')] })
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1', [thread('other', '/tmp/project')])
    let finish!: (value: unknown) => void
    gatewayMocks.mutateThreadQueue.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    state.removeQueuedMessage('a')
    await flushMicrotasks()
    expect(state.selectedThreadQueuedMessages.value.map((item) => item.id)).toEqual(['b'])
    emit({ method: 'thread/deleted', params: { threadId: 'thread-1' } })
    finish({ data: { 'thread-1': [message('b')], other: [message('keep')] } })
    await flushMicrotasks()
    state.primeSelectedThread('thread-1')
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    state.primeSelectedThread('other')
    expect(state.selectedThreadQueuedMessages.value.map((item) => item.id)).toEqual(['keep'])
  })

  it('discards a queue refresh that started before deletion', async () => {
    gatewayMocks.getThreadQueueState.mockResolvedValue({ 'thread-1': [message('a')] })
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    let finish!: (value: unknown) => void
    gatewayMocks.getThreadQueueState.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } })
    expect(state.selectedThreadQueuedMessages.value).toHaveLength(1)
    state.forgetDeletedThread('thread-1')
    finish({ 'thread-1': [message('a')] })
    await flushMicrotasks()
    state.primeSelectedThread('thread-1')
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
  })

  it('sends only a removal by ID from stale clients and keeps persisted queues on teardown', async () => {
    const message = (id: string) => ({ id, text: id, imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' })
    let stored: any = { 'thread-1': [message('a'), message('b')] }
    gatewayMocks.getThreadQueueState.mockImplementation(async () => structuredClone(stored))
    gatewayMocks.mutateThreadQueue.mockImplementation(async (id, op) => {
      stored[id] = stored[id].filter((message: any) => message.id !== op.id)
      return { data: structuredClone(stored) }
    })
    const first = await setupTurnLifecycleNotificationState('thread-1')
    const second = await setupTurnLifecycleNotificationState('thread-1')
    first.state.removeQueuedMessage('a')
    await flushMicrotasks()
    second.state.removeQueuedMessage('b')
    await flushMicrotasks()
    expect(stored['thread-1']).toEqual([])
    expect(gatewayMocks.mutateThreadQueue.mock.calls).toEqual([
      ['thread-1', { type: 'remove', id: 'a' }], ['thread-1', { type: 'remove', id: 'b' }],
    ])
    first.state.stopPolling()
    expect(gatewayMocks.mutateThreadQueue).toHaveBeenCalledTimes(2)
  })
})

describe('turn completion ownership', () => {
  it('does not let an older main turn completion stop a newer active turn', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'new-turn' } } })
    emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'old-turn', status: 'completed' } } })
    expect(state.selectedThread.value?.inProgress).toBe(true)
  })

})

describe('selected fork pagination', () => {
  it('keeps older history reachable after forking a long conversation', async () => {
    installTestWindow()
    const detail = { model: 'gpt-5.5', modelProvider: 'codex', messages: [{ id: 'reply', role: 'assistant', text: 'selected reply', turnId: 'selected-turn', turnIndex: 24 }], inProgress: false, activeTurnId: '', hasMoreOlder: true, turnIndexByTurnId: { 'selected-turn': 24 } }
    gatewayMocks.resumeThread.mockResolvedValue(detail)
    gatewayMocks.getThreadDetail.mockResolvedValue(detail)
    gatewayMocks.forkThread.mockResolvedValue({ threadId: 'new-fork', cwd: '/tmp', model: 'gpt-5.5', messages: detail.messages })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.renameThread.mockResolvedValue(undefined)
    const state = useDesktopState()
    await state.loadMessages('source')
    expect(await state.forkThreadFromTurn('source', 'selected-turn')).toBe('new-fork')
    expect(state.hasMoreOlderMessages.value).toBe(true)
  })

})

describe('history rollback capability', () => {
  it('does not mutate files or history when rollback is unsupported', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    expect(await state.rollbackSelectedThread('turn-1')).toBe(false)
    expect(gatewayMocks.rollbackThreadAndFiles).not.toHaveBeenCalled()
    expect(state.error.value).toContain('does not support')
  })
  it('reports a rejected revert without replacing the displayed messages', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.supportsThreadRollback.mockResolvedValue(true)
    gatewayMocks.rollbackThreadAndFiles.mockRejectedValue(new Error('revert rejected'))
    const previous = state.messages.value
    expect(await state.rollbackSelectedThread('turn-1')).toBe(false)
    expect(state.messages.value).toEqual(previous)
    expect(state.error.value).toBe('revert rejected')
    expect(state.isRollingBack.value).toBe(false)
  })
  it('surfaces file errors after a successful history rollback', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.supportsThreadRollback.mockResolvedValue(true)
    gatewayMocks.rollbackThreadAndFiles.mockResolvedValue({ messages: [], fileErrors: ['file changed externally'] })
    expect(await state.rollbackSelectedThread('turn-1')).toBe(true)
    expect(state.error.value).toContain('file changed externally')
    expect(state.isRollingBack.value).toBe(false)
  })
  it('allows draft restoration and keeps retained messages when the post-revert read fails', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.supportsThreadRollback.mockResolvedValue(true)
    const messages = [{ id: 'earlier-message', role: 'user', text: 'Keep this message', turnId: 'earlier' }]
    gatewayMocks.rollbackThreadAndFiles.mockResolvedValue({ messages, fileErrors: ['file changed externally'], historyError: 'retained history could not be reloaded' })
    gatewayMocks.resumeThread.mockRejectedValue(new Error('read interrupted'))
    gatewayMocks.getThreadDetail.mockRejectedValue(new Error('read interrupted'))
    expect(await state.rollbackSelectedThread('turn-1')).toBe(true)
    expect(state.messages.value).toEqual(messages)
    expect(state.error.value).toContain('retained history could not be reloaded')
    expect(state.error.value).toContain('file changed externally')
    expect(state.isRollingBack.value).toBe(false)
  })
})

describe('side memory event races', () => {
  const sidePage = (messages: UiMessage[], hasMoreNewer = false) => ({
    messages, inProgress: false, activeTurnId: '', hasMoreOlder: true, hasMoreNewer,
    turnIndexByTurnId: Object.fromEntries(messages.filter((message) => message.turnId).map((message) => [message.turnId!, message.turnIndex ?? 0])),
  })
  const sideRow = (id: string, index: number): UiMessage => ({ id, role: 'assistant', text: id, turnId: `turn-${index}`, turnIndex: index })

  it('restores the same queued payload after a failed latest read and retries it once', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('active-side-turn')
    await state.sendSideConversationMessage('first')
    const images = ['data:image/png;base64,fixture']
    const skills = [{ name: 'review', path: '/skills/review' }]
    const files = [{ label: 'notes.md', path: '/tmp/notes.md', fsPath: '/tmp/notes.md' }]
    await state.sendSideConversationMessage('keep queued payload', images, skills, 'queue', files)
    await state.sendSideConversationMessage('following payload', [], [], 'queue')
    const originalQueue = [...state.sideConversationQueuedMessages.value]
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.loadOlderMessages('side-thread-default')
    gatewayMocks.getLatestThreadMessages.mockRejectedValueOnce(new Error('history offline'))
    emit({ method: 'turn/completed', params: { threadId: 'side-thread-default', turn: { id: 'active-side-turn', status: 'completed' } } })
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.sideConversationError.value).toBe('history offline')
    expect(state.sideConversationQueuedMessages.value).toEqual([{ ...originalQueue[0], manualRetry: true }, originalQueue[1]])
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([sideRow('C', 2)]))
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('retry-turn')
    state.steerSideConversationQueuedMessage(originalQueue[0]!.id)
    state.steerSideConversationQueuedMessage(originalQueue[0]!.id)
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.startThreadTurn.mock.calls[1]?.slice(0, 3)).toEqual(['side-thread-default', 'keep queued payload', images])
    expect(gatewayMocks.startThreadTurn.mock.calls[1]?.slice(5, 8)).toEqual([skills, files, 'default'])
    expect(state.sideConversationQueuedMessages.value).toEqual([originalQueue[1]])
  })

  it('restores the original queue position after a rejected manual steering send', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('active-side-turn')
    await state.sendSideConversationMessage('first')
    for (const text of ['before', 'retry', 'after']) await state.sendSideConversationMessage(text, [], [], 'queue')
    const originalQueue = [...state.sideConversationQueuedMessages.value]
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('steer rejected'))
    state.steerSideConversationQueuedMessage(originalQueue[1]!.id)
    await flushMicrotasks()
    expect(state.sideConversationQueuedMessages.value).toEqual([originalQueue[0], { ...originalQueue[1], manualRetry: true }, originalQueue[2]])
    expect(state.isSideConversationInProgress.value).toBe(true)
  })

  it('keeps a direct failed send with attachments available for editing and retry', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    state.setSideConversationCollaborationMode('plan')
    const images = ['data:image/png;base64,fixture']
    const skills = [{ name: 'review', path: '/skills/review' }]
    const files = [{ label: 'notes.md', path: '/tmp/notes.md', fsPath: '/tmp/notes.md' }]
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('send rejected'))
    await state.sendSideConversationMessage('retry this payload', images, skills, 'steer', files)
    expect(state.sideConversationMessages.value.some((message) => message.text === 'retry this payload')).toBe(false)
    expect(state.sideConversationQueuedMessages.value).toEqual([expect.objectContaining({
      text: 'retry this payload', imageUrls: images, skills, fileAttachments: files, collaborationMode: 'plan',
    })])
    expect(state.sideConversationError.value).toBe('send rejected')
  })

  it('does not restore a failed queued send into a replacement side conversation', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('active-side-turn')
    await state.sendSideConversationMessage('first')
    await state.sendSideConversationMessage('old queued payload', [], [], 'queue')
    let reject!: (error: Error) => void
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise<string>((_resolve, fail) => { reject = fail }))
    state.steerSideConversationQueuedMessage(state.sideConversationQueuedMessages.value[0]!.id)
    await flushMicrotasks()
    state.endSideConversation()
    gatewayMocks.startSideConversation.mockResolvedValueOnce({ threadId: 'replacement-side-thread' })
    await state.openSideConversation('thread-1')
    reject(new Error('old send rejected'))
    await flushMicrotasks()
    expect(state.sideConversationThreadId.value).toBe('replacement-side-thread')
    expect(state.sideConversationQueuedMessages.value).toEqual([])
    expect(state.sideConversationError.value).toBe('')
  })

  it('implements a side plan once in Default without changing the main mode', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    state.setSelectedCollaborationMode('plan')
    state.setSideConversationCollaborationMode('plan')
    let finish!: (turnId: string) => void
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve }))
    const first = state.implementSideConversationPlan('plan-turn')
    const duplicate = state.implementSideConversationPlan('plan-turn')
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[0]).toBe('side-thread-default')
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[1]).toBe('Implement')
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[7]).toBe('default')
    expect(state.selectedCollaborationMode.value).toBe('plan')
    expect(state.sideConversationCollaborationMode.value).toBe('default')
    expect(state.isSideConversationImplementingPlan.value).toBe(true)
    finish('implemented-turn')
    await Promise.all([first, duplicate])
    expect(state.isSideConversationImplementingPlan.value).toBe(false)
  })

  it('blocks side sending and plan implementation while speed settings are updating', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    state.setSideConversationCollaborationMode('plan')
    state.isUpdatingSpeedMode.value = true
    await state.sendSideConversationMessage('blocked')
    await state.implementSideConversationPlan('plan-turn')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.sideConversationMessages.value).toEqual([])
    expect(state.sideConversationQueuedMessages.value.map((message) => message.text)).toEqual(['blocked'])
    expect(state.sideConversationCollaborationMode.value).toBe('plan')
  })

  it('keeps a submitted payload if a speed save starts during the latest history read', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.loadOlderMessages('side-thread-default')
    let finish!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const send = state.sendSideConversationMessage('keep during speed save')
    await flushMicrotasks()
    state.isUpdatingSpeedMode.value = true
    finish(sidePage([sideRow('C', 2)]))
    await send
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.sideConversationQueuedMessages.value.map((message) => message.text)).toEqual(['keep during speed save'])
  })

  it('retains a queued side message during a speed save and starts it once afterward', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('first-side-turn').mockResolvedValueOnce('next-side-turn')
    await state.sendSideConversationMessage('first')
    await state.sendSideConversationMessage('next', [], [], 'queue')
    let finish!: () => void
    gatewayMocks.setCodexSpeedMode.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    const save = state.updateSelectedSpeedMode('fast')
    emit({ method: 'turn/completed', params: { threadId: 'side-thread-default', turn: { id: 'first-side-turn', status: 'completed' } } })
    await flushMicrotasks()
    expect(state.sideConversationQueuedMessages.value.map((message) => message.text)).toEqual(['next'])
    state.steerSideConversationQueuedMessage(state.sideConversationQueuedMessages.value[0]!.id)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    finish()
    await save
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn.mock.calls.map((call) => call[1])).toEqual(['first', 'next'])
    expect(gatewayMocks.startThreadTurn.mock.lastCall?.[8]).toBe('fast')
    expect(state.sideConversationQueuedMessages.value).toEqual([])
  })

  it.each([false, true])('resumes an auto-dequeued side message after a speed save during latest reading, rejected=%s', async (rejected) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('first-side-turn').mockResolvedValueOnce('next-side-turn')
    await state.sendSideConversationMessage('first')
    await state.sendSideConversationMessage('next', [], [], 'queue')
    const queuedId = state.sideConversationQueuedMessages.value[0]!.id
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.loadOlderMessages('side-thread-default')
    let finishHistory!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finishHistory = resolve }))
    emit({ method: 'turn/completed', params: { threadId: 'side-thread-default', turn: { id: 'first-side-turn', status: 'completed' } } })
    await flushMicrotasks()
    expect(finishHistory).toBeTypeOf('function')
    expect(state.sideConversationQueuedMessages.value).toEqual([])
    let finishSpeed!: () => void
    gatewayMocks.setCodexSpeedMode.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finishSpeed = () => rejected ? reject(new Error('speed save failed')) : resolve()
    }))
    const save = state.updateSelectedSpeedMode('fast')
    finishHistory(sidePage([sideRow('C', 2)]))
    await flushMicrotasks()
    expect(state.sideConversationQueuedMessages.value[0]?.id).toBe(queuedId)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    finishSpeed()
    await save
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn.mock.calls.map((call) => call[1])).toEqual(['first', 'next'])
    expect(state.sideConversationQueuedMessages.value).toEqual([])
  })

  it('keeps a failed side send for explicit retry when it fails during a speed save', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    let rejectSend!: (cause: Error) => void
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise<string>((resolve, reject) => { rejectSend = reject }))
    const send = state.sendSideConversationMessage('retry explicitly')
    await flushMicrotasks()
    let finishSpeed!: () => void
    gatewayMocks.setCodexSpeedMode.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSpeed = resolve }))
    const save = state.updateSelectedSpeedMode('fast')
    rejectSend(new Error('send failed'))
    await send
    finishSpeed()
    await save
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.sideConversationQueuedMessages.value.map((message) => message.text)).toEqual(['retry explicitly'])
    expect(state.sideConversationError.value).toBe('send failed')
  })

  it.each([false, true])('removes only a failed local send while steering=%s', async (steering) => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    if (steering) {
      gatewayMocks.startThreadTurn.mockResolvedValueOnce('active-side-turn')
      await state.sendSideConversationMessage('first')
    }
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('send failed'))
    await state.sendSideConversationMessage('failed question')
    expect(state.sideConversationMessages.value.some((message) => message.text === 'failed question')).toBe(false)
    expect(state.isSideConversationInProgress.value).toBe(steering)
    expect(state.sideConversationError.value).toBe('send failed')
    expect(state.sideConversationLiveOverlay.value?.errorText).toBe('send failed')
    expect(state.sideConversationQueuedMessages.value.map((message) => message.text)).toEqual(['failed question'])
    if (steering) expect(state.sideConversationMessages.value.some((message) => message.text === 'first')).toBe(true)
  })

  it('restores latest before sending from history and resumes output following', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.loadOlderMessages('side-thread-default')
    expect(state.sideConversationIsHistoryWindow.value).toBe(true)
    let finish!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('new-turn')
    const send = state.sendSideConversationMessage('from history')
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    finish(sidePage([sideRow('C', 2)]))
    await send
    expect(state.sideConversationIsHistoryWindow.value).toBe(false)
    expect(state.sideConversationFollowLatestRevision.value).toBe(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['latest', 'success'], ['latest', 'failure'],
    ['send', 'success'], ['send', 'failure'],
  ] as const)('waits for a valid latest window from side history via %s when the post-completion read ends in %s', async (action, result) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const current = sideRow('C', 2)
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([current]))
    await state.loadLatestMessages('side-thread-default')
    const params = { threadId: 'side-thread-default', turnId: 'turn-3' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.loadOlderMessages(params.threadId)
    expect(state.sideConversationIsHistoryWindow.value).toBe(true)
    gatewayMocks.getLatestThreadMessages.mockClear()
    let finishOld!: (page: unknown) => void
    let finishFresh!: (page: unknown) => void
    let rejectFresh!: (cause: Error) => void
    gatewayMocks.getLatestThreadMessages
      .mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve }))
      .mockImplementationOnce(() => new Promise((resolve, reject) => { finishFresh = resolve; rejectFresh = reject }))
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('follow-up-turn')
    let settled = false
    const operation = action === 'latest' ? state.loadLatestMessages(params.threadId) : state.sendSideConversationMessage('from history')
    const done = operation.then(() => { settled = true; return '' }, (cause: Error) => { settled = true; return cause.message })
    await flushMicrotasks()
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: 'final answer' } } })
    emit({ method: 'turn/completed', params: { ...params, turn: { id: params.turnId, status: 'completed' } } })
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    finishOld(sidePage([current]))
    await flushMicrotasks()
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(2)
    expect(settled).toBe(false)
    expect(state.sideConversationIsHistoryWindow.value).toBe(true)
    expect(state.sideConversationHasMoreNewer.value).toBe(true)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    if (result === 'failure') {
      rejectFresh(new Error('fresh read failed'))
      expect(await done).toBe(action === 'latest' ? 'fresh read failed' : '')
      expect(state.sideConversationIsHistoryWindow.value).toBe(true)
      expect(state.sideConversationHistoryError.value).toBe('fresh read failed')
      expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
      if (action === 'send') {
        expect(state.sideConversationQueuedMessages.value.map((message) => message.text)).toEqual(['from history'])
        expect(state.sideConversationError.value).toBe('fresh read failed')
      }
    } else {
      const reply: UiMessage = { id: 'reply', role: 'assistant', text: 'final answer', turnId: params.turnId, turnIndex: 3 }
      finishFresh(sidePage([current, reply]))
      expect(await done).toBe('')
      expect(state.sideConversationIsHistoryWindow.value).toBe(false)
      expect(state.sideConversationHasMoreNewer.value).toBe(false)
      expect(state.sideConversationMessages.value.filter((row) => row.id === 'reply')).toHaveLength(1)
      expect(state.sideConversationError.value).toBe('')
      expect(state.sideConversationHistoryError.value).toBe('')
      expect(state.sideConversationQueuedMessages.value).toEqual([])
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(action === 'send' ? 1 : 0)
    }
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(2)
    expect(state.sideConversationLoadingNewer.value).toBe(false)
  })

  it('keeps the history window and skips sending if restoring latest fails', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.loadOlderMessages('side-thread-default')
    const before = state.sideConversationMessages.value
    gatewayMocks.getLatestThreadMessages.mockRejectedValueOnce(new Error('read failed'))
    await state.sendSideConversationMessage('from history')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.sideConversationMessages.value).toEqual(before)
    expect(state.sideConversationIsHistoryWindow.value).toBe(true)
    expect(state.sideConversationFollowLatestRevision.value).toBe(0)
    expect(state.sideConversationQueuedMessages.value.map((message) => message.text)).toEqual(['from history'])
  })

  it('preserves a minimized history window without requesting latest on restoration', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.loadOlderMessages('side-thread-default')
    state.hideSideConversation()
    const before = state.sideConversationMessages.value
    gatewayMocks.getLatestThreadMessages.mockClear()
    await state.openSideConversation('thread-1')
    expect(gatewayMocks.getLatestThreadMessages).not.toHaveBeenCalled()
    expect(state.sideConversationIsHistoryWindow.value).toBe(true)
    expect(state.sideConversationMessages.value).toEqual(before)
  })

  it('absorbs a completed plan snapshot before retention can restore the stale live plan', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    emit({ method: 'turn/started', params: { threadId: 'side-thread-default', turn: { id: 'plan-turn' } } })
    emit({ method: 'turn/plan/updated', params: { threadId: 'side-thread-default', turnId: 'plan-turn', plan: [{ step: 'Check', status: 'inProgress' }] } })
    const live = state.sideConversationMessages.value.find((message) => message.plan)
    expect(live).toBeDefined()
    const final: UiMessage = { ...live!, messageType: 'plan', text: 'Completed plan', plan: { steps: [{ step: 'Check', status: 'completed' }] } }
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([final]))
    await state.loadLatestMessages('side-thread-default')
    expect(state.sideConversationMessages.value.filter((message) => message.id === final.id)).toEqual([expect.objectContaining({ messageType: 'plan', text: 'Completed plan', plan: final.plan })])
    expect(state.getLiveMessagesForThread('side-thread-default').some((message) => message.id === final.id)).toBe(false)
  })

  it('continues side body, command and plan deltas from the absorbed snapshot prefix', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    const snapshot: UiMessage[] = [
      { id: 'reply', role: 'assistant', text: 'body prefix', turnId: params.turnId, turnIndex: 0, messageType: 'agentMessage.live' },
      { id: 'command', role: 'system', text: '', turnId: params.turnId, turnIndex: 0, messageType: 'commandExecution', commandExecution: { command: 'echo', cwd: null, status: 'inProgress', aggregatedOutput: 'command prefix', exitCode: null } },
      { id: 'side-turn:plan', role: 'assistant', text: 'plan prefix', turnId: params.turnId, turnIndex: 0, messageType: 'plan.live' },
    ]
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage(snapshot))
    await state.loadLatestMessages(params.threadId)
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: ' + delta' } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'command', delta: ' + delta' } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: ' + delta' } })
    await vi.advanceTimersByTimeAsync(50)
    const rows = state.sideConversationMessages.value
    expect(rows.find((message) => message.id === 'reply')?.text).toBe('body prefix + delta')
    expect(rows.find((message) => message.id === 'command')?.commandExecution?.aggregatedOutput).toBe('command prefix + delta')
    expect(rows.find((message) => message.id === 'side-turn:plan')?.text).toBe('plan prefix + delta')
    expect(new Set(rows.map((message) => message.id)).size).toBe(rows.length)
  })

  it('runs one latest read after an in-flight older read instead of treating it as latest', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getLatestThreadMessages.mockClear()
    let finish!: (page: unknown) => void
    gatewayMocks.getOlderThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const older = state.loadOlderMessages('side-thread-default')
    const latest = state.loadLatestMessages('side-thread-default')
    const duplicate = state.loadLatestMessages('side-thread-default')
    expect(gatewayMocks.getLatestThreadMessages).not.toHaveBeenCalled()
    finish(sidePage([sideRow('B', 1)], true))
    await Promise.all([older, latest, duplicate])
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    expect(state.sideConversationIsHistoryWindow.value).toBe(false)
    expect(state.sideConversationMessages.value.map((message) => message.id)).toEqual(['C'])
  })

  it('places an older row changed during latest reading before a newer snapshot turn', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([sideRow('A', 0), sideRow('B', 1)]))
    await state.loadLatestMessages('side-thread-default')
    let finish!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const load = state.loadLatestMessages('side-thread-default')
    emit({ method: 'item/completed', params: { threadId: 'side-thread-default', turnId: 'turn-0', item: { id: 'A', type: 'agentMessage', text: 'updated A' } } })
    finish(sidePage([sideRow('C', 2)]))
    await load
    expect(state.sideConversationMessages.value.map((message) => [message.id, message.text])).toEqual([['A', 'updated A'], ['C', 'C']])
  })

  it.each(['snapshot', 'expired'] as const)('retains a transferred side reply and coalesces the post-completion read after a stale %s', async (result) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const previous = sideRow('A', 0)
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([previous]))
    await state.loadLatestMessages('side-thread-default')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: 'final answer' } } })
    gatewayMocks.getLatestThreadMessages.mockClear()
    let finishOld!: (page: unknown) => void
    let rejectOld!: (cause: Error) => void
    let finishFresh!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages
      .mockImplementationOnce(() => new Promise((resolve, reject) => { finishOld = resolve; rejectOld = reject }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishFresh = resolve }))
    const oldRead = state.loadLatestMessages(params.threadId)
    const completed = { method: 'turn/completed', params: { ...params, turn: { id: params.turnId, status: 'completed' } } }
    emit(completed)
    const latest = state.loadLatestMessages(params.threadId)
    const duplicate = state.loadLatestMessages(params.threadId)
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    if (result === 'snapshot') finishOld({ ...sidePage([previous], true), historyTruncated: true })
    else rejectOld(new CodexApiError('expired', { code: 'http_error', status: 410 }))
    await flushMicrotasks()
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(2)
    expect(state.sideConversationMessages.value.filter((row) => row.id === 'reply')).toEqual([expect.objectContaining({ text: 'final answer' })])
    expect(state.getLiveMessagesForThread(params.threadId)).toEqual([])
    expect(state.sideConversationHistoryError.value).toBe('')
    expect(state.sideConversationHistoryTruncated.value).toBe(false)
    expect(state.sideConversationHasMoreOlder.value).toBe(true)
    expect(state.sideConversationHasMoreNewer.value).toBe(false)
    expect(state.sideConversationIsHistoryWindow.value).toBe(false)
    // A replay must not invalidate the fresh read or schedule another request.
    emit(completed)
    const reply: UiMessage = { id: 'reply', role: 'assistant', text: 'final answer confirmed', turnId: params.turnId, turnIndex: 1, messageType: 'agentMessage' }
    finishFresh(sidePage([previous, reply]))
    await Promise.all([oldRead, latest, duplicate])
    expect(state.sideConversationMessages.value.filter((row) => row.id === 'reply')).toEqual([expect.objectContaining(reply)])
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(2)
    expect(state.sideConversationLoadingNewer.value).toBe(false)
  })

  it('keeps a valid side snapshot across a duplicate turn-start notification', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const started = { method: 'turn/started', params: { threadId: 'side-thread-default', turn: { id: 'side-turn' } } }
    emit(started)
    gatewayMocks.getLatestThreadMessages.mockClear()
    let finish!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const load = state.loadLatestMessages('side-thread-default')
    emit(started)
    const duplicate = state.loadLatestMessages('side-thread-default')
    const reply: UiMessage = { id: 'reply', role: 'assistant', text: 'server reply', turnId: 'side-turn', turnIndex: 0 }
    finish(sidePage([reply]))
    await Promise.all([load, duplicate])
    expect(state.sideConversationMessages.value.find((row) => row.id === 'reply')).toMatchObject(reply)
    expect(state.isSideConversationInProgress.value).toBe(true)
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
  })

  it('ignores an old side latest snapshot after a new turn starts without changing its body or paging flags', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const previous = sideRow('A', 0)
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([previous]))
    await state.loadLatestMessages('side-thread-default')
    let finish!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const load = state.loadLatestMessages('side-thread-default')
    const params = { threadId: 'side-thread-default', turnId: 'new-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'command', type: 'commandExecution', command: 'echo new', status: 'inProgress', aggregatedOutput: '' } } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: 'new body' } } })
    finish({ ...sidePage([{ ...previous, text: 'stale body' }], true), historyTruncated: true })
    await load
    expect(state.sideConversationMessages.value.find((row) => row.id === previous.id)?.text).toBe(previous.text)
    expect(state.sideConversationMessages.value.find((row) => row.id === 'reply')?.text).toBe('new body')
    expect(state.sideConversationMessages.value.find((row) => row.id === 'command')?.commandExecution?.status).toBe('inProgress')
    expect(state.isSideConversationInProgress.value).toBe(true)
    expect(state.sideConversationHasMoreNewer.value).toBe(false)
    expect(state.sideConversationHistoryTruncated.value).toBe(false)
    expect(state.sideConversationLoadingNewer.value).toBe(false)
  })

  it('reuses a 409 latest fallback issued after side completion even when paging started before it', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const previous = sideRow('A', 0)
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([previous]))
    await state.loadLatestMessages('side-thread-default')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: 'final answer' } } })
    gatewayMocks.getLatestThreadMessages.mockClear()
    let rejectPage!: (cause: Error) => void
    let finishFallback!: (page: unknown) => void
    gatewayMocks.getOlderThreadMessages.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectPage = reject }))
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finishFallback = resolve }))
    const older = state.loadOlderMessages(params.threadId)
    emit({ method: 'turn/completed', params: { ...params, turn: { id: params.turnId, status: 'completed' } } })
    const latest = state.loadLatestMessages(params.threadId)
    rejectPage(new CodexApiError('stale_window', { code: 'http_error', status: 409 }))
    await flushMicrotasks()
    const reply: UiMessage = { id: 'reply', role: 'assistant', text: 'final answer', turnId: params.turnId, turnIndex: 1 }
    finishFallback(sidePage([previous, reply]))
    await Promise.all([older, latest])
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    expect(state.sideConversationMessages.value.filter((row) => row.id === 'reply')).toHaveLength(1)
    expect(state.sideConversationIsHistoryWindow.value).toBe(false)
  })

  it('keeps a newer same-ID live reply when an older temporary snapshot returns late', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    let finish!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const load = state.loadLatestMessages('side-thread-default')
    emit({ method: 'item/completed', params: { threadId: 'side-thread-default', turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'new final answer' } } })
    finish({ messages: [{ id: 'reply', role: 'assistant', text: 'old answer', turnId: 'turn', turnIndex: 0 }], inProgress: false, activeTurnId: '', hasMoreOlder: false, startTurnIndex: 0, turnIndexByTurnId: { turn: 0 } })
    await load
    expect(state.sideConversationMessages.value.filter((row) => row.id === 'reply')).toEqual([expect.objectContaining({ text: 'new final answer' })])
  })
  it('batches side正文、命令和推理增量，并在完成事件前冲刷', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'command', type: 'commandExecution', command: 'echo', status: 'inProgress', aggregatedOutput: '' } } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'first' } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'command', delta: 'output' } })
    emit({ method: 'item/reasoning/summaryTextDelta', params: { ...params, itemId: 'reason', delta: 'thinking' } })
    expect(state.getLiveMessagesForThread(params.threadId).find((row) => row.id === 'reply')).toBeUndefined()
    expect(state.getLiveMessagesForThread(params.threadId).find((row) => row.id === 'command')?.commandExecution?.aggregatedOutput).toBe('')
    await vi.advanceTimersByTimeAsync(50)
    expect(state.getLiveMessagesForThread(params.threadId).find((row) => row.id === 'reply')?.text).toBe('first')
    expect(state.getLiveMessagesForThread(params.threadId).find((row) => row.id === 'command')?.commandExecution?.aggregatedOutput).toBe('output')
    expect(state.sideConversationLiveOverlay.value?.reasoningText).toBe('thinking')
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: ' last' } })
    emit({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'completed' } } })
    expect(state.sideConversationMessages.value.find((row) => row.id === 'reply')?.text).toBe('first last')
  })

  it('flushes overdue side text on the next delta when the timer is throttled', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    try {
      emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'one' } })
      clock.mockReturnValue(80)
      emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: ' two' } })
      expect(state.sideConversationMessages.value.find(row => row.id === 'reply')?.text).toBe('one two')
    } finally {
      clock.mockRestore()
    }
  })

  it('continues side deltas after the visible and minimized preview limits', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    const append = (delta: string) => emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta } })
    const reply = () => state.sideConversationMessages.value.find(row => row.id === 'reply')!
    append('x'.repeat(EPHEMERAL_MESSAGE_CHARS + 10))
    append('first')
    await vi.advanceTimersByTimeAsync(50)
    expect(reply().textTruncated).toBe(true)
    expect(reply().text).toHaveLength(EPHEMERAL_MESSAGE_CHARS)
    expect(reply().text.endsWith('first')).toBe(true)
    state.hideSideConversation()
    append(' second')
    await vi.advanceTimersByTimeAsync(50)
    expect(reply().text).toHaveLength(64 * 1024)
    expect(reply().text.endsWith('first second')).toBe(true)
  })

  it('bounds side正文与命令状态，最小化后保留队列和同一个临时会话', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: params.turnId } } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: 'x'.repeat(EPHEMERAL_MESSAGE_CHARS + 10) } } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'command', type: 'commandExecution', command: 'echo', status: 'completed', aggregatedOutput: 'y'.repeat(100000) } } })
    expect(state.sideConversationMessages.value.find((row) => row.id === 'reply')).toMatchObject({ textTruncated: true })
    expect(state.sideConversationMessages.value.find((row) => row.id === 'reply')?.text.length).toBe(EPHEMERAL_MESSAGE_CHARS)
    expect(state.getLiveMessagesForThread(params.threadId).find((row) => row.id === 'command')?.commandExecution).toMatchObject({ outputTruncated: true, outputTotalLength: 100000 })
    await state.sendSideConversationMessage('queued', [], [], 'queue')
    state.hideSideConversation()
    expect(state.sideConversationMessages.value.find((row) => row.id === 'reply')?.text.length).toBe(64 * 1024)
    expect(state.sideConversationQueuedMessages.value.map((row) => row.text)).toEqual(['queued'])
    await state.openSideConversation('thread-1')
    expect(state.sideConversationThreadId.value).toBe(params.threadId)
    expect(gatewayMocks.startSideConversation).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledWith(params.threadId, 20, 'ephemeral')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalledWith(params.threadId)
  })

  it('coalesces side pagination and rejects a response after the window closes', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    let finish!: (page: unknown) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const first = state.loadLatestMessages('side-thread-default')
    const second = state.loadLatestMessages('side-thread-default')
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    state.endSideConversation()
    finish({ messages: [{ id: 'late', role: 'assistant', text: 'late answer' }], inProgress: false, activeTurnId: '', hasMoreOlder: false, startTurnIndex: 0, turnIndexByTurnId: {} })
    await Promise.all([first, second])
    expect(state.getLiveMessagesForThread('side-thread-default')).toEqual([])
    expect(state.sideConversationMessages.value).toEqual([])
  })

  it('keeps side messages without a duplicate RPC error when the temporary thread has expired', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(sidePage([sideRow('C', 2)], false))
    await state.loadLatestMessages('side-thread-default')
    const saved = state.sideConversationMessages.value
    gatewayMocks.getLatestThreadMessages.mockRejectedValueOnce(new CodexApiError('expired', { code: 'http_error', status: 410 }))
    gatewayMocks.getThreadSummary.mockRejectedValueOnce(new Error('RPC thread/read: thread not found'))
    await state.loadLatestMessages('side-thread-default')
    expect(state.sideContextExpired.value).toBe(true)
    expect(state.sideConversationMessages.value).toEqual(saved)
    expect(state.sideConversationLiveOverlay.value?.errorText).toBeFalsy()
    expect(state.sideConversationHistoryError.value).toBe('')
    expect(state.sideConversationError.value).toBe('')
    gatewayMocks.getThreadSummary.mockClear()
    gatewayMocks.getLatestThreadMessages.mockClear()
    await state.loadMessages('side-thread-default', { force: true })
    await state.loadLatestMessages('side-thread-default')
    expect(gatewayMocks.getThreadSummary).not.toHaveBeenCalled()
    expect(gatewayMocks.getLatestThreadMessages).not.toHaveBeenCalled()
  })

  it('keeps side metadata failures retryable without reporting a failed turn', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getThreadSummary.mockRejectedValueOnce(new Error('RPC thread/read: timeout'))
    await expect(state.loadMessages('side-thread-default', { force: true })).rejects.toThrow('timeout')
    expect(state.sideContextExpired.value).toBe(false)
    expect(state.sideConversationLiveOverlay.value?.errorText).toBeFalsy()
    expect(state.sideConversationHistoryError.value).toContain('timeout')
    gatewayMocks.getLatestThreadMessages.mockClear()
    gatewayMocks.getThreadSummary.mockClear()
    await state.retrySideConversationSync()
    expect(gatewayMocks.getThreadSummary).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getLatestThreadMessages).not.toHaveBeenCalled()
    expect(state.sideConversationHistoryError.value).toBe('')
  })

  it('retries the failed older side page without jumping to the latest window', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce({ ...sidePage([sideRow('C', 2)], false), hasMoreOlder: true })
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getLatestThreadMessages.mockClear()
    gatewayMocks.getOlderThreadMessages.mockClear()
    gatewayMocks.getOlderThreadMessages.mockRejectedValueOnce(new Error('page timeout'))
    await expect(state.loadOlderMessages('side-thread-default')).rejects.toThrow('page timeout')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(sidePage([sideRow('B', 1)], true))
    await state.retrySideConversationSync()
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getOlderThreadMessages.mock.calls[1]).toEqual(gatewayMocks.getOlderThreadMessages.mock.calls[0])
    expect(gatewayMocks.getLatestThreadMessages).not.toHaveBeenCalled()
    expect(state.sideConversationHistoryError.value).toBe('')
  })

  it('restores latest side history on stale anchors without reactivating an idle turn', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const page = { messages: [{ id: 'reply', role: 'assistant', text: 'cached', turnId: 'turn', turnIndex: 5 }], inProgress: true, activeTurnId: 'old', hasMoreOlder: true, hasMoreNewer: false, historyTruncated: true, startTurnIndex: 5, turnIndexByTurnId: { turn: 5 } }
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(page)
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getOlderThreadMessages.mockRejectedValueOnce(new CodexApiError('stale_window', { code: 'http_error', status: 409 }))
    await state.loadOlderMessages('side-thread-default')
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenCalledWith('side-thread-default', 'turn', 10, 'ephemeral')
    expect(state.sideConversationHistoryTruncated.value).toBe(true)
    expect(state.isSideConversationInProgress.value).toBe(false)
    gatewayMocks.getLatestThreadMessages.mockRejectedValueOnce(new CodexApiError('expired', { code: 'http_error', status: 410 }))
    await expect(state.loadLatestMessages('side-thread-default')).rejects.toMatchObject({ status: 410 })
    expect(state.sideConversationHasMoreOlder.value).toBe(false)
    expect(state.sideConversationMessages.value.some((row) => row.text === 'cached')).toBe(true)
  })

  it.each([
    ['older', 'before-fallback'], ['older', 'during-fallback'],
    ['newer', 'before-fallback'], ['newer', 'during-fallback'],
  ] as const)('reuses a successful 409 latest fallback for %s when latest is requested %s', async (direction, timing) => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(sidePage([sideRow('C', 2)], direction === 'newer'))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getLatestThreadMessages.mockClear()
    let rejectPage!: (cause: unknown) => void
    let finishLatest!: (page: unknown) => void
    const pageMock = direction === 'older' ? gatewayMocks.getOlderThreadMessages : gatewayMocks.getNewerThreadMessages
    pageMock.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectPage = reject }))
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finishLatest = resolve }))
    const page = direction === 'older' ? state.loadOlderMessages('side-thread-default') : state.loadNewerMessages('side-thread-default')
    let latest: Promise<void> | undefined
    if (timing === 'before-fallback') latest = state.loadLatestMessages('side-thread-default')
    rejectPage(new CodexApiError('stale_window', { code: 'http_error', status: 409 }))
    await flushMicrotasks()
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    if (timing === 'during-fallback') latest = state.loadLatestMessages('side-thread-default')
    finishLatest(sidePage([sideRow('C', 2)]))
    await Promise.all([page, latest])
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    expect(state.sideConversationIsHistoryWindow.value).toBe(false)
    expect(state.sideConversationMessages.value.map((message) => message.id)).toEqual(['C'])
  })

  it('retries latest for a waiting caller when the 409 fallback fails', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(sidePage([sideRow('C', 2)]))
    await state.loadLatestMessages('side-thread-default')
    gatewayMocks.getLatestThreadMessages.mockClear()
    gatewayMocks.getOlderThreadMessages.mockRejectedValueOnce(new CodexApiError('stale_window', { code: 'http_error', status: 409 }))
    let rejectLatest!: (cause: Error) => void
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectLatest = reject }))
    const older = state.loadOlderMessages('side-thread-default')
    const failedRead = expect(older).rejects.toThrow('fallback failed')
    const latest = state.loadLatestMessages('side-thread-default')
    await flushMicrotasks()
    rejectLatest(new Error('fallback failed'))
    await Promise.all([failedRead, latest])
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(2)
    expect(state.sideConversationHistoryError.value).toBe('')
    expect(state.sideConversationMessages.value.map((message) => message.id)).toEqual(['C'])
  })

  it('clears pending side deltas without recreating closed state', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    emit({ method: 'turn/started', params: { threadId: 'side-thread-default', turn: { id: 'turn' } } })
    emit({ method: 'item/agentMessage/delta', params: { threadId: 'side-thread-default', turnId: 'turn', itemId: 'reply', delta: 'pending' } })
    state.endSideConversation()
    await vi.advanceTimersByTimeAsync(100)
    expect(state.getLiveMessagesForThread('side-thread-default')).toEqual([])
  })

  it('updates a late final item without duplicating the saved side reply', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    const params = { threadId: 'side-thread-default', turnId: 'side-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'side-turn' } } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'partial' } })
    await state.loadMessages(params.threadId, { force: true })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: 'final answer' } } })
    expect(state.sideConversationMessages.value.filter(message => message.text.includes('answer') || message.text === 'partial')).toEqual([
      expect.objectContaining({ text: 'final answer' }),
    ])
  })

  it('ignores running metadata that arrives after a completed turn', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.openSideConversation('thread-1')
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadSummary.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const load = state.loadMessages('side-thread-default', { force: true })
    emit({ method: 'turn/started', params: { threadId: 'side-thread-default', turn: { id: 'new' } } })
    emit({ method: 'turn/completed', params: { threadId: 'side-thread-default', turn: { id: 'new', status: 'completed' } } })
    finish({ inProgress: true })
    await load
    expect(state.isSideConversationInProgress.value).toBe(false)
  })
})

describe('bounded thread working sets', () => {
  function page(start: number, count: number, hasMoreNewer = false) {
    const messages = Array.from({ length: count }, (_, offset) => ({
      id: `message-${start + offset}`, role: 'user' as const, text: `Question ${start + offset}`,
      turnId: `turn-${start + offset}`, turnIndex: start + offset,
    }))
    return {
      messages, startTurnIndex: start, nextTurnIndex: start + count,
      inProgress: false, activeTurnId: '', hasMoreOlder: start > 0, hasMoreNewer,
      turnIndexByTurnId: Object.fromEntries(messages.map((message) => [message.turnId, message.turnIndex])),
    }
  }

  beforeEach(() => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({ messages: [], historyExcluded: true, turnIndexByTurnId: {}, subagents: [] })
    gatewayMocks.getThreadDetail.mockResolvedValue({ ...page(20, 10), model: '', modelProvider: '', subagents: [] })
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(page(20, 20))
  })

  async function runningHistoryState() {
    const setup = await setupTurnLifecycleNotificationState('thread-1')
    const current: UiMessage[] = [
      { id: 'C', role: 'assistant', text: 'c', turnId: 'turn-C', turnIndex: 1, messageType: 'agentMessage' },
      { id: 'cmd', role: 'system', text: 'run', turnId: 'turn-C', turnIndex: 1, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'inProgress', aggregatedOutput: 'output', exitCode: null } },
      { id: 'turn-C:plan', role: 'assistant', text: 'plan', turnId: 'turn-C', turnIndex: 1, messageType: 'plan' },
    ]
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: current, inProgress: true, activeTurnId: 'turn-C', hasMoreOlder: true, turnIndexByTurnId: { 'turn-C': 1 } })
    await setup.state.loadMessages('thread-1')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce({ messages: [{ id: 'A', role: 'user', text: 'question', turnId: 'turn-A', turnIndex: 0 }], hasMoreOlder: false, turnIndexByTurnId: { 'turn-A': 0 } })
    await setup.state.loadOlderMessages()
    return { ...setup, current }
  }

  it.each([false, true])('absorbs hidden same-ID updates before leaving history on a final newer page with rows=%s', async (hasRows) => {
    vi.useFakeTimers()
    const { state, emit } = await runningHistoryState()
    const history = state.messages.value
    const params = { threadId: 'thread-1', turnId: 'turn-C' }
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'C', delta: 'd' } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'd' } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'd' } })
    vi.advanceTimersByTime(50)
    expect(state.messages.value).toEqual(history)
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce(page(2, hasRows ? 1 : 0))
    await state.loadNewerMessages()
    expect(gatewayMocks.getNewerThreadMessages).toHaveBeenCalledWith('thread-1', 'turn-C')
    expect(state.selectedThreadIsHistoryWindow.value).toBe(false)
    const rows = state.messages.value
    expect(rows.map(message => message.id)).toEqual(['A', 'C', 'cmd', 'turn-C:plan', ...(hasRows ? ['message-2'] : [])])
    expect(rows.find(message => message.id === 'C')?.text).toBe('cd')
    expect(rows.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput).toBe('outputd')
    expect(rows.find(message => message.id === 'turn-C:plan')?.text).toBe('pland')
    expect(state.getLiveMessagesForThread('thread-1')).toEqual([])
    expect(new Set(rows.map(message => message.id)).size).toBe(rows.length)
    state.stopPolling()
  })

  it('retains anchor command completion across an idle history sync and the final empty newer page', async () => {
    vi.useFakeTimers()
    const { state, emit, current } = await runningHistoryState()
    const params = { threadId: 'thread-1', turnId: 'turn-C' }
    emit({ method: 'item/completed', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'run', status: 'completed', aggregatedOutput: 'finished', exitCode: 0 } } })
    emit({ method: 'turn/completed', params: { ...params, turn: { id: 'turn-C', status: 'completed' } } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: current, inProgress: false, activeTurnId: '', hasMoreOlder: true, turnIndexByTurnId: { 'turn-C': 1 } })
    await state.loadMessages('thread-1', { force: true, silent: true })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.status).toBe('inProgress')
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce(page(2, 0))
    await state.loadNewerMessages()
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution).toMatchObject({ status: 'completed', aggregatedOutput: 'finished', exitCode: 0 })
    expect(state.messages.value.filter(message => message.id === 'cmd')).toHaveLength(1)
    state.stopPolling()
  })

  it('keeps hidden anchor updates while newer pages remain and absorbs them at the final boundary', async () => {
    vi.useFakeTimers()
    const { state, emit } = await runningHistoryState()
    emit({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-C', itemId: 'C', delta: 'd' } })
    vi.advanceTimersByTime(50)
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce(page(2, 1, true))
    await state.loadNewerMessages()
    expect(state.selectedThreadIsHistoryWindow.value).toBe(true)
    expect(state.messages.value.find(message => message.id === 'C')?.text).toBe('c')
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce(page(3, 0))
    await state.loadNewerMessages()
    expect(state.selectedThreadIsHistoryWindow.value).toBe(false)
    expect(state.messages.value.filter(message => message.id === 'C')).toEqual([expect.objectContaining({ text: 'cd' })])
    state.stopPolling()
  })

  it.each([false, true])('rebases intermediate newer-page live prefixes and protects updates during the read=%s', async (updateDuringRead) => {
    vi.useFakeTimers()
    const { state, emit } = await runningHistoryState()
    const params = { threadId: 'thread-1', turnId: 'turn-R' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-R' } } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'R', delta: 'a' } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'cmd-R', type: 'commandExecution', command: 'run' } } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd-R', delta: 'a' } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'a' } })
    vi.advanceTimersByTime(50)
    let finish!: (value: unknown) => void
    gatewayMocks.getNewerThreadMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = state.loadNewerMessages()
    if (updateDuringRead) {
      emit({ method: 'item/completed', params: { ...params, item: { id: 'R', type: 'agentMessage', text: 'replacement' } } })
      emit({ method: 'item/completed', params: { ...params, item: { id: 'cmd-R', type: 'commandExecution', command: 'run', status: 'completed', aggregatedOutput: 'finished', exitCode: 0 } } })
      emit({ method: 'item/plan/delta', params: { ...params, delta: 'z' } })
    }
    finish({
      ...page(2, 1, true), turnIndexByTurnId: { 'turn-R': 2 },
      messages: [
        { id: 'R', role: 'assistant', text: 'abc', turnId: 'turn-R', turnIndex: 2, messageType: 'agentMessage' },
        { id: 'cmd-R', role: 'system', text: 'run', turnId: 'turn-R', turnIndex: 2, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'inProgress', aggregatedOutput: 'abc', exitCode: null } },
        { id: 'turn-R:plan', role: 'assistant', text: 'abc', turnId: 'turn-R', turnIndex: 2, messageType: 'plan' },
      ],
    })
    await loading
    const replyText = updateDuringRead ? 'replacement' : 'abc'
    const output = updateDuringRead ? 'finished' : 'abc'
    const planText = updateDuringRead ? 'az' : 'abc'
    expect(state.selectedThreadIsHistoryWindow.value).toBe(true)
    expect(state.messages.value.find(message => message.id === 'R')?.text).toBe(replyText)
    expect(state.getLiveMessagesForThread('thread-1').find(message => message.id === 'R')?.text).toBe(replyText)
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'R', delta: 'd' } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd-R', delta: 'd' } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'd' } })
    vi.advanceTimersByTime(50)
    expect(state.messages.value.find(message => message.id === 'R')?.text).toBe(replyText)
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce(page(3, 0))
    await state.loadNewerMessages()
    expect(gatewayMocks.getNewerThreadMessages.mock.calls.slice(-2)).toEqual([
      ['thread-1', 'turn-C'], ['thread-1', 'turn-R'],
    ])
    expect(state.selectedThreadIsHistoryWindow.value).toBe(false)
    const rows = state.messages.value
    expect(rows.find(message => message.id === 'R')?.text).toBe(`${replyText}d`)
    expect(rows.find(message => message.id === 'cmd-R')?.commandExecution).toMatchObject({
      aggregatedOutput: `${output}d`, status: updateDuringRead ? 'completed' : 'inProgress', exitCode: updateDuringRead ? 0 : null,
    })
    expect(rows.find(message => message.id === 'turn-R:plan')?.text).toBe(`${planText}d`)
    expect(rows.map(message => message.id)).toEqual(['A', 'C', 'cmd', 'turn-C:plan', 'R', 'cmd-R', 'turn-R:plan'])
    expect(state.getLiveMessagesForThread('thread-1')).toEqual([])
    state.stopPolling()
  })

  it.each([false, true])('protects fuller live content that predates a stale newer-page read with final=%s', async (finalPage) => {
    vi.useFakeTimers()
    const { state, emit } = await runningHistoryState()
    const params = { threadId: 'thread-1', turnId: 'turn-R' }
    const commands: UiMessage[] = [
      { id: 'cmd-output', role: 'system', text: 'run', turnId: 'turn-R', turnIndex: 2, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'completed', aggregatedOutput: 'full output', outputOffset: 89, outputTotalLength: 100, exitCode: 0 } },
      { id: 'cmd-tail', role: 'system', text: 'run', turnId: 'turn-R', turnIndex: 2, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'completed', aggregatedOutput: 'full output', outputOffset: 89, outputTotalLength: 100, exitCode: 0 } },
      { id: 'cmd-status', role: 'system', text: 'run', turnId: 'turn-R', turnIndex: 2, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'completed', aggregatedOutput: 'abc', outputOffset: 0, outputTotalLength: 3, exitCode: 0 } },
    ]
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-R' } } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'R', delta: 'abc' } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'abc' } })
    for (const command of commands) {
      emit({ method: 'item/completed', params: { ...params, item: { id: command.id, type: 'commandExecution', ...command.commandExecution } } })
    }
    vi.advanceTimersByTime(50)
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce({
      ...page(2, 1, !finalPage), turnIndexByTurnId: { 'turn-R': 2 },
      messages: [
        { id: 'R', role: 'assistant', text: 'a', turnId: 'turn-R', turnIndex: 2, messageType: 'agentMessage' },
        { ...commands[0], commandExecution: { ...commands[0]!.commandExecution!, aggregatedOutput: 'old', outputOffset: 0, outputTotalLength: 3 } },
        { ...commands[1], commandExecution: { ...commands[1]!.commandExecution!, aggregatedOutput: 'put', outputOffset: 97 } },
        { ...commands[2], commandExecution: { ...commands[2]!.commandExecution!, status: 'inProgress', exitCode: null } },
        { id: 'turn-R:plan', role: 'assistant', text: 'a', turnId: 'turn-R', turnIndex: 2, messageType: 'plan' },
      ],
    })
    await state.loadNewerMessages()
    expect(state.selectedThreadIsHistoryWindow.value).toBe(!finalPage)
    const current = state.getCurrentTurnMessagesForThread('thread-1')
    expect(current.find(message => message.id === 'R')?.text).toBe('abc')
    expect(current.find(message => message.id === 'turn-R:plan')?.text).toBe('abc')
    for (const command of commands) {
      expect(current.find(message => message.id === command.id)?.commandExecution).toMatchObject(command.commandExecution!)
    }
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'R', delta: 'd' } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: 'd' } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd-output', delta: 'd' } })
    vi.advanceTimersByTime(50)
    if (!finalPage) {
      gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce(page(3, 0))
      await state.loadNewerMessages()
    }
    const rows = state.messages.value
    expect(state.selectedThreadIsHistoryWindow.value).toBe(false)
    expect(rows.find(message => message.id === 'R')?.text).toBe('abcd')
    expect(rows.find(message => message.id === 'turn-R:plan')?.text).toBe('abcd')
    expect(rows.find(message => message.id === 'cmd-output')?.commandExecution).toMatchObject({
      aggregatedOutput: 'full outputd', outputOffset: 89, outputTotalLength: 101, status: 'completed', exitCode: 0,
    })
    expect(new Set(rows.map(message => message.id)).size).toBe(rows.length)
    expect(state.getLiveMessagesForThread('thread-1')).toEqual([])
    state.stopPolling()
  })

  it('accepts a shorter non-prefix reply replacement from a newer page', async () => {
    vi.useFakeTimers()
    const { state, emit } = await runningHistoryState()
    const params = { threadId: 'thread-1', turnId: 'turn-R' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-R' } } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'R', delta: 'draft answer' } })
    vi.advanceTimersByTime(50)
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce({
      ...page(2, 1), turnIndexByTurnId: { 'turn-R': 2 },
      messages: [{ id: 'R', role: 'assistant', text: 'done', turnId: 'turn-R', turnIndex: 2, messageType: 'agentMessage' }],
    })
    await state.loadNewerMessages()
    expect(state.messages.value.find(message => message.id === 'R')?.text).toBe('done')
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'R', delta: '!' } })
    vi.advanceTimersByTime(50)
    expect(state.messages.value.find(message => message.id === 'R')?.text).toBe('done!')
    expect(state.getLiveMessagesForThread('thread-1')).toEqual([])
    state.stopPolling()
  })

  it.each(['cached', 'uncached', 'history', 'oversized'] as const)('rebases a %s child from its independent snapshot before applying another delta', async (kind) => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1', [thread('child', '/tmp/project')])
    const reply: UiMessage = { id: 'reply', role: 'assistant', text: 'a', turnId: 'child-turn', turnIndex: 1, messageType: 'agentMessage' }
    if (kind !== 'uncached') {
      state.primeSelectedThread('child')
      gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: [reply], inProgress: true, activeTurnId: 'child-turn', hasMoreOlder: true, turnIndexByTurnId: { 'child-turn': 1 } })
      await state.loadMessages('child')
      if (kind === 'history') {
        gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce({ messages: [{ id: 'older', role: 'user', text: 'question', turnId: 'older-turn', turnIndex: 0 }], hasMoreOlder: false, turnIndexByTurnId: { 'older-turn': 0 } })
        await state.loadOlderMessages()
      }
    }
    state.primeSelectedThread('thread-1')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, subagents: [{ threadId: 'child', prompt: '', message: '', status: 'running' }] })
    await state.loadMessages('thread-1')
    const text = kind === 'oversized' ? 'a'.repeat(300_000) : 'abc'
    state.prepareSubagentSnapshot('child')([
      { ...reply, text },
      { id: 'cmd', role: 'system', text: 'run', turnId: 'child-turn', turnIndex: 1, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'inProgress', aggregatedOutput: 'snapshot output', exitCode: null } },
      { id: 'child-turn:plan', role: 'assistant', text: 'snapshot plan', turnId: 'child-turn', turnIndex: 1, messageType: 'plan' },
    ])
    emit({ method: 'item/agentMessage/delta', params: { threadId: 'child', turnId: 'child-turn', itemId: 'reply', delta: 'd' } })
    emit({ method: 'item/commandExecution/outputDelta', params: { threadId: 'child', turnId: 'child-turn', itemId: 'cmd', delta: 'd' } })
    emit({ method: 'item/plan/delta', params: { threadId: 'child', turnId: 'child-turn', delta: 'd' } })
    vi.advanceTimersByTime(50)
    const visible = state.getCurrentTurnMessagesForThread('child')
    expect(visible.find(message => message.id === 'reply')?.text).toBe(`${text}d`)
    expect(visible.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput).toBe('snapshot outputd')
    expect(visible.find(message => message.id === 'child-turn:plan')?.text).toBe('snapshot pland')
    expect(visible).toHaveLength(3)
    if (kind === 'history') {
      state.primeSelectedThread('child')
      expect(state.selectedThreadIsHistoryWindow.value).toBe(true)
      expect(state.messages.value.find(message => message.id === 'reply')?.text).toBe('a')
    }
    state.stopPolling()
  })

  it('protects child deltas and completed replacement text received during an independent snapshot read', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const reply: UiMessage = { id: 'reply', role: 'assistant', text: 'a', turnId: 'turn', turnIndex: 0, messageType: 'agentMessage' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: [reply], inProgress: true, activeTurnId: 'turn', hasMoreOlder: false, turnIndexByTurnId: { turn: 0 } })
    await state.loadMessages('thread-1')
    const accept = state.prepareSubagentSnapshot('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn' }
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'd' } })
    accept([reply])
    expect(state.messages.value[0]?.text).toBe('ad')
    const acceptCompleted = state.prepareSubagentSnapshot('thread-1')
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: 'replacement' } } })
    acceptCompleted([reply])
    expect(state.messages.value[0]?.text).toBe('replacement')
    state.stopPolling()
  })

  it('rejects a child snapshot after a new lifecycle starts', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const accept = state.prepareSubagentSnapshot('thread-1')
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'new-turn' } } })
    emit({ method: 'item/completed', params: { threadId: 'thread-1', turnId: 'new-turn', item: { id: 'new', type: 'agentMessage', text: 'new body' } } })
    accept([{ id: 'old', role: 'assistant', text: 'old body', turnId: 'old-turn', turnIndex: 0 }])
    expect(state.getCurrentTurnMessagesForThread('thread-1').map(message => message.id)).toEqual(['new'])
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking')
    state.stopPolling()
  })

  it('does not shorten a cached child prefix or command tail when the independent snapshot is stale before the read', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('child')
    const reply: UiMessage = { id: 'reply', role: 'assistant', text: 'abc', turnId: 'turn', turnIndex: 0, messageType: 'agentMessage' }
    const command: UiMessage = { id: 'cmd', role: 'system', text: 'run', turnId: 'turn', turnIndex: 0, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'completed', aggregatedOutput: 'full output', outputTotalLength: 100, exitCode: 0 } }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: [reply, command], inProgress: true, activeTurnId: 'turn', hasMoreOlder: false, turnIndexByTurnId: { turn: 0 } })
    await state.loadMessages('child')
    state.prepareSubagentSnapshot('child')([
      { ...reply, text: 'a' },
      { ...command, commandExecution: { ...command.commandExecution!, status: 'inProgress', aggregatedOutput: 'old', outputTotalLength: 3, exitCode: null } },
    ])
    expect(state.getCurrentTurnMessagesForThread('child').find(message => message.id === 'reply')?.text).toBe('abc')
    expect(state.getCurrentTurnMessagesForThread('child').find(message => message.id === 'cmd')?.commandExecution)
      .toMatchObject({ aggregatedOutput: 'full output', outputTotalLength: 100, status: 'completed', exitCode: 0 })
    state.stopPolling()
  })

  it.each(['detail', 'latest'] as const)('releases absorbed live rows that the %s snapshot budget discards', async (kind) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const messages: UiMessage[] = ['A', 'C'].map((id, turnIndex) => ({
      id, role: 'assistant', text: id.repeat(600_000), messageType: 'agentMessage', turnId: `turn-${id}`, turnIndex,
    }))
    for (const message of messages) {
      const params = { threadId: 'thread-1', turnId: message.turnId }
      emit({ method: 'turn/started', params: { ...params, turn: { id: message.turnId } } })
      emit({ method: 'item/completed', params: { ...params, item: { id: message.id, type: 'agentMessage', text: message.text } } })
      emit({ method: 'turn/completed', params: { ...params, turn: { id: message.turnId, status: 'completed' } } })
    }
    const snapshot = { model: '', modelProvider: '', messages, inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { 'turn-A': 0, 'turn-C': 1 } }
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot)
    gatewayMocks.getLatestThreadMessages.mockResolvedValue(snapshot)
    for (let read = 0; read < 3; read += 1) {
      if (kind === 'detail') await state.loadMessages('thread-1', { force: true, silent: true })
      else await state.loadLatestMessages('thread-1')
      expect(state.messages.value.filter(message => message.role === 'assistant').map(message => message.id)).toEqual(['C'])
      expect(state.getLiveMessagesForThread('thread-1')).toEqual([])
    }
    state.stopPolling()
  })

  it('keeps the history body unchanged when a restored running reply crosses its text budget', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const current: UiMessage = { id: 'C', role: 'assistant', text: 'c'.repeat(600_000), turnId: 'turn-C', turnIndex: 1, messageType: 'agentMessage' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: [current], inProgress: true, activeTurnId: 'turn-C', hasMoreOlder: true, turnIndexByTurnId: { 'turn-C': 1 } })
    await state.loadMessages('thread-1')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce({ messages: [{ id: 'A', role: 'user', text: 'a'.repeat(300_000), turnId: 'turn-A', turnIndex: 0 }], hasMoreOlder: false, turnIndexByTurnId: { 'turn-A': 0 } })
    await state.loadOlderMessages()
    const history = state.messages.value
    emit({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-C', itemId: 'C', delta: 'd'.repeat(200_000) } })
    vi.advanceTimersByTime(50)
    expect(state.selectedThreadIsHistoryWindow.value).toBe(true)
    expect(state.messages.value).toEqual(history)
    expect(state.messages.value.map(message => message.id)).toEqual(['A', 'C'])
    expect(state.getCurrentTurnMessagesForThread('thread-1')[0]?.text).toHaveLength(800_000)
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce({ messages: [{ ...current, text: `${current.text}${'d'.repeat(200_000)}` }], inProgress: true, activeTurnId: 'turn-C', hasMoreOlder: true, hasMoreNewer: false, turnIndexByTurnId: { 'turn-C': 1 } })
    await state.loadLatestMessages('thread-1')
    expect(state.selectedThreadIsHistoryWindow.value).toBe(false)
    expect(state.messages.value.map(message => message.id)).toEqual(['C'])
    expect(state.messages.value[0]?.text).toHaveLength(800_000)
    state.stopPolling()
  })

  it('exposes cached child reply, command and plan updates through the current-turn panel view', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1', [thread('child', '/tmp/project')])
    const messages: UiMessage[] = [
      { id: 'reply', role: 'assistant', text: 'reply', turnId: 'child-turn', turnIndex: 0, messageType: 'agentMessage' },
      { id: 'cmd', role: 'system', text: 'run', turnId: 'child-turn', turnIndex: 0, messageType: 'commandExecution', commandExecution: { command: 'run', cwd: null, status: 'inProgress', aggregatedOutput: 'output', exitCode: null } },
      { id: 'child-turn:plan', role: 'assistant', text: 'plan', turnId: 'child-turn', turnIndex: 0, messageType: 'plan' },
    ]
    state.primeSelectedThread('child')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages, inProgress: true, activeTurnId: 'child-turn', hasMoreOlder: false, turnIndexByTurnId: { 'child-turn': 0 } })
    await state.loadMessages('child')
    state.primeSelectedThread('thread-1')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ model: '', modelProvider: '', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, subagents: [{ threadId: 'child', prompt: '', message: '', status: 'running' }] })
    await state.loadMessages('thread-1')
    const params = { threadId: 'child', turnId: 'child-turn' }
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: ' continued' } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: ' continued' } })
    emit({ method: 'item/plan/delta', params: { ...params, delta: ' continued' } })
    vi.advanceTimersByTime(50)
    const visible = state.getCurrentTurnMessagesForThread('child')
    expect(visible.map(message => message.id)).toEqual(['reply', 'cmd', 'child-turn:plan'])
    expect(visible.find(message => message.id === 'reply')?.text).toBe('reply continued')
    expect(visible.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput).toBe('output continued')
    expect(visible.find(message => message.id === 'child-turn:plan')?.text).toBe('plan continued')
    expect(state.getLiveMessagesForThread('child')).toEqual([])
    state.stopPolling()
  })

  it('retains only twenty complete turns across long sequences of silent refreshes', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    for (let start = 30; start <= 300; start += 10) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(start, 10), model: '', modelProvider: '', subagents: [] })
      await state.loadMessages('bounded', { silent: true, force: true })
    }
    expect(state.messages.value).toHaveLength(20)
    expect(state.messages.value[0].turnIndex).toBe(290)
    expect(state.messages.value.at(-1)?.turnIndex).toBe(309)
    expect(state.hasMoreOlderMessages.value).toBe(true)
    state.stopPolling()
  })

  it.each([false, true])('restores an overlapping snapshot in server order with silent=%s', async (silent) => {
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(22, 1), model: '', modelProvider: '', subagents: [] })
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(20, 3), model: '', modelProvider: '', subagents: [] })
    await state.loadMessages('bounded', { force: true, silent })
    expect(state.messages.value.map(message => message.id)).toEqual(['message-20', 'message-21', 'message-22'])
    state.stopPolling()
  })

  it('uses server turn indices while preserving the item order within a restored turn', async () => {
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(19, 1), model: '', modelProvider: '', subagents: [] })
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...page(20, 1), model: '', modelProvider: '', subagents: [],
      messages: [
        { id: 'question', role: 'user', text: 'Question', turnId: 'turn-20', turnIndex: 0, createdAtIso: '2026-05-01T00:00:02Z' },
        { id: 'command', role: 'assistant', text: 'Command', turnId: 'turn-20', turnIndex: 0, createdAtIso: '2026-05-01T00:00:01Z' },
        { id: 'answer', role: 'assistant', text: 'Answer', turnId: 'turn-20', turnIndex: 0, createdAtIso: '2026-05-01T00:00:00Z' },
      ],
    })
    await state.loadMessages('bounded', { silent: true, force: true })
    expect(state.messages.value.map(message => message.id)).toEqual(['message-19', 'question', 'command', 'answer'])
    expect(state.messages.value.map(message => message.turnIndex)).toEqual([19, 20, 20, 20])
    state.stopPolling()
  })

  it.each([
    ['detail', 'first', 'first second'],
    ['latest', 'first', 'first second'],
    ['detail', 'first second server', 'first second server'],
    ['latest', 'first second server', 'first second server'],
  ] as const)('merges same-ID append-compatible text during %s restoration with snapshot=%s', async (kind, snapshotText, expectedText) => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn-30' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-30' } } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'first' } })
    vi.advanceTimersByTime(50)
    let finish: (value: unknown) => void = () => {}
    const api = kind === 'detail' ? gatewayMocks.getThreadDetail : gatewayMocks.getLatestThreadMessages
    api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = kind === 'detail' ? state.loadMessages('thread-1', { force: true }) : state.loadLatestMessages()
    await flushMicrotasks()
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: ' second' } })
    finish({
      ...page(30, 1), model: '', modelProvider: '', subagents: [], inProgress: true, activeTurnId: 'turn-30',
      messages: [{ id: 'reply', role: 'assistant', text: snapshotText, turnId: 'turn-30', turnIndex: 30, messageType: 'agentMessage' }],
    })
    await loading
    expect(state.messages.value.filter(message => message.id === 'reply')).toEqual([
      expect.objectContaining({ text: expectedText, messageType: 'agentMessage' }),
    ])
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: ' third' } })
    vi.advanceTimersByTime(50)
    expect(state.messages.value.filter(message => message.id === 'reply')).toEqual([
      expect.objectContaining({ text: `${expectedText} third`, messageType: 'agentMessage.live' }),
    ])
    emit({ method: 'item/completed', params: { ...params, item: { id: 'reply', type: 'agentMessage', text: `${expectedText} third final` } } })
    expect(state.messages.value.filter(message => message.id === 'reply')).toEqual([
      expect.objectContaining({ text: `${expectedText} third final`, turnIndex: 30 }),
    ])
    state.stopPolling()
  })

  it('restores a live command once and continues bounded output from the persisted prefix', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn-30' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-30' } } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'run' } } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'first' } })
    vi.advanceTimersByTime(50)
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = state.loadMessages('thread-1', { force: true })
    await flushMicrotasks()
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: ' second' } })
    finish({
      ...page(30, 1), model: '', modelProvider: '', subagents: [], inProgress: true, activeTurnId: 'turn-30',
      messages: [{ id: 'cmd', role: 'assistant', text: '', turnId: 'turn-30', turnIndex: 30, messageType: 'commandExecution',
        commandExecution: { command: 'run', cwd: null, status: 'inProgress', aggregatedOutput: 'first', exitCode: null } }],
    })
    await loading
    expect(state.messages.value.filter(message => message.id === 'cmd')).toHaveLength(1)
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput).toBe('first second')
    emit({ method: 'item/started', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'run' } } })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput).toBe('first second')
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'x'.repeat(100_000) } })
    vi.advanceTimersByTime(50)
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution).toMatchObject({
      aggregatedOutput: 'x'.repeat(65_536), outputTotalLength: 100_012, outputOffset: 34_476,
    })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'run', aggregatedOutput: `first second${'x'.repeat(100_000)}`, status: 'completed', exitCode: 0 } } })
    expect(state.messages.value.filter(message => message.id === 'cmd')).toHaveLength(1)
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.status).toBe('completed')
    emit({ method: 'item/started', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'run' } } })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution).toMatchObject({
      status: 'completed', exitCode: 0, outputTotalLength: 100_012,
    })
    state.stopPolling()
  })

  it('continues a restored same-ID plan delta from its persisted prefix', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...page(30, 1), model: '', modelProvider: '', subagents: [], inProgress: true, activeTurnId: 'turn-30',
      messages: [{ id: 'turn-30:plan', role: 'assistant', text: 'restored plan', turnId: 'turn-30', turnIndex: 30, messageType: 'plan' }],
    })
    await state.loadMessages('thread-1')
    emit({ method: 'item/plan/delta', params: { threadId: 'thread-1', turnId: 'turn-30', delta: ' continued' } })
    expect(state.messages.value.filter(message => message.id === 'turn-30:plan')).toEqual([
      expect.objectContaining({ text: 'restored plan continued', turnIndex: 30, messageType: 'plan.live' }),
    ])
    state.stopPolling()
  })

  it('does not let an old idle detail clear a new turn, command or reasoning', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = state.loadMessages('thread-1', { force: true })
    await flushMicrotasks()
    const params = { threadId: 'thread-1', turnId: 'new-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'new-turn' } } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'new-command', type: 'commandExecution', command: 'running' } } })
    emit({ method: 'item/reasoning/summaryTextDelta', params: { ...params, itemId: 'reasoning', delta: 'new reasoning' } })
    finish({ ...page(20, 10), model: '', modelProvider: '', subagents: [] })
    await loading
    expect(state.selectedThread.value?.inProgress).toBe(true)
    expect(state.messages.value.find(message => message.id === 'new-command')?.commandExecution?.status).toBe('inProgress')
    expect(state.selectedLiveOverlay.value?.reasoningText).toBe('new reasoning')
    state.stopPolling()
  })

  it.each(['first', 'first second server'])('keeps restored command completion and chooses output by cursor with snapshot=%s', async (snapshotOutput) => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn-30' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-30' } } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'run' } } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'first' } })
    vi.advanceTimersByTime(50)
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = state.loadMessages('thread-1', { force: true })
    await flushMicrotasks()
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: ' second' } })
    finish({
      ...page(30, 1), model: '', modelProvider: '', subagents: [],
      messages: [{ id: 'cmd', role: 'system', text: 'run', turnId: 'turn-30', turnIndex: 30, messageType: 'commandExecution',
        commandExecution: { command: 'run', cwd: null, status: 'completed', aggregatedOutput: snapshotOutput, outputTotalLength: snapshotOutput.length, exitCode: 0 } }],
    })
    await loading
    expect(state.messages.value.filter(message => message.id === 'cmd')).toEqual([
      expect.objectContaining({ commandExecution: expect.objectContaining({
        aggregatedOutput: snapshotOutput === 'first' ? 'first second' : snapshotOutput, status: 'completed', exitCode: 0,
      }) }),
    ])
    state.stopPolling()
  })

  it('retains C across repeated wider silent snapshots when the text budget only fits C', async () => {
    const snapshot = page(20, 3)
    for (const message of snapshot.messages) message.text = `${message.id}:${'x'.repeat(600_000)}`
    gatewayMocks.getThreadDetail.mockResolvedValue({ ...snapshot, model: '', modelProvider: '', subagents: [] })
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    expect(state.messages.value.map(message => message.id)).toEqual(['message-22'])
    for (let refresh = 0; refresh < 3; refresh += 1) {
      await state.loadMessages('bounded', { silent: true, force: true })
      expect(state.messages.value.map(message => message.id)).toEqual(['message-22'])
      expect(state.messages.value[0]?.text).toBe(snapshot.messages[2].text)
    }
    state.stopPolling()
  })

  it.each(['detail', 'latest'] as const)('does not replace a newer turn error with a delayed %s failure', async (kind) => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    let reject: (cause: Error) => void = () => {}
    const api = kind === 'detail' ? gatewayMocks.getThreadDetail : gatewayMocks.getLatestThreadMessages
    api.mockImplementationOnce(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest }))
    const loading = kind === 'detail' ? state.loadMessages('thread-1', { force: true }) : state.loadLatestMessages()
    await flushMicrotasks()
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'new-turn' } } })
    emit({ method: 'error', params: { threadId: 'thread-1', turnId: 'new-turn', message: 'new turn failed' } })
    reject(new Error('old read failed'))
    await loading
    expect(state.selectedLiveOverlay.value?.errorText).toBe('new turn failed')
    expect(state.error.value).not.toBe('old read failed')
    state.stopPolling()
  })

  it('keeps a repeated main send pending when the snapshot only contains its older turn', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    const snapshot = { ...page(20, 1), model: '', modelProvider: '', subagents: [] }
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot)
    await state.loadMessages('thread-1')
    let finishSend: (value: string) => void = () => {}
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise(resolve => { finishSend = resolve }))
    const sending = state.sendMessageToSelectedThread('Question 20')
    await flushMicrotasks()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.selectedThread.value?.inProgress).toBe(true)
    await state.loadMessages('thread-1', { force: true })
    expect(state.messages.value.filter(message => message.role === 'user' && message.text === 'Question 20')).toHaveLength(1)
    expect(state.selectedThread.value?.inProgress).toBe(true)
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking')
    finishSend('turn-21')
    await sending
    state.stopPolling()
  })

  it('accepts late skill metadata and keeps a distinct pending steer with the same text', () => {
    const user: UiMessage = { id: 'original', role: 'user', text: 'continue', turnId: 'turn', messageType: 'userMessage' }
    const enriched = { ...user, skills: [{ name: 'check', path: '/first/SKILL.md' }] }
    const pending = { ...user, id: 'pending', skills: [{ name: 'check', path: '/second/SKILL.md' }], messageType: 'userMessage.optimistic.steer' }
    const options = { turnIndexByTurnId: {}, nextTurnIndex: 1 }
    const previous = [user, pending]
    const baseline = new Map(previous.map(message => [message.id, message]))
    const updated = mergeMessageSnapshot(previous, [enriched], baseline, [], new Map(), options)
    expect(updated).toEqual([enriched, pending])
    const confirmed = { ...user, id: 'confirmed', skills: pending.skills }
    expect(mergeMessageSnapshot(updated, [enriched, confirmed], baseline, [], new Map(), options))
      .toEqual([enriched, confirmed])
  })

  it('replaces a repeated optimistic question only when its own user turn appears in the snapshot', () => {
    const older = page(20, 1).messages[0]
    const optimistic: UiMessage = { id: 'optimistic-new', role: 'user', text: older.text, messageType: 'userMessage.optimistic' }
    const previous: UiMessage[] = [older, optimistic]
    const initialById = new Map(previous.map(message => [message.id, message]))
    const options = { turnIndexByTurnId: { 'turn-20': 20, 'turn-21': 21 }, nextTurnIndex: 21 }
    const retained = mergeMessageSnapshot(previous, [older], initialById, [], new Map(), options)
    expect(retained.map(message => message.id)).toEqual([older.id, optimistic.id])
    const ownUser = { ...older, id: 'new-user', turnId: 'turn-21', turnIndex: 21 }
    const restored = mergeMessageSnapshot(retained, [older, ownUser], initialById, [], new Map(), options)
    expect(restored.map(message => message.id)).toEqual([older.id, ownUser.id])
  })

  it.each([100, 101])('selects protected command output by cursor before tail length for snapshot cursor=%s', (snapshotCursor) => {
    const local: UiMessage = {
      id: 'cmd', role: 'system', text: 'run', turnId: 'turn-20', turnIndex: 20,
      commandExecution: { command: 'run', cwd: null, status: 'inProgress', aggregatedOutput: 'full output', outputOffset: 89, outputTotalLength: 100, exitCode: null },
    }
    const snapshot: UiMessage = {
      ...local,
      commandExecution: { ...local.commandExecution!, aggregatedOutput: 'put', outputOffset: snapshotCursor - 3, outputTotalLength: snapshotCursor },
    }
    const merged = mergeMessageSnapshot([local], [snapshot], new Map(), [local], new Map(), {
      turnIndexByTurnId: { 'turn-20': 20 }, nextTurnIndex: 21,
    })
    expect(merged[0]?.commandExecution).toMatchObject(snapshotCursor === 100 ? local.commandExecution! : snapshot.commandExecution!)
  })

  it('positions unknown-turn local rows relative to retained snapshot IDs', () => {
    const first = page(20, 1).messages[0]
    const last = page(21, 1).messages[0]
    const optimistic: UiMessage = { id: 'optimistic-new', role: 'user', text: 'New question', messageType: 'userMessage.optimistic' }
    const previous: UiMessage[] = [first, optimistic, last]
    const restored = mergeMessageSnapshot(previous, [first, last], new Map(previous.map(message => [message.id, message])), [], new Map(), {
      turnIndexByTurnId: { 'turn-20': 20, 'turn-21': 21 }, nextTurnIndex: 22,
    })
    expect(restored.map(message => message.id)).toEqual([first.id, optimistic.id, last.id])
  })

  it('restores a wider resumed snapshot after the recent preview without keeping the preview first', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    gatewayMocks.getRecentThreadDetail.mockResolvedValueOnce(page(22, 1))
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = state.loadMessages('bounded')
    await flushMicrotasks()
    expect(state.messages.value.map(message => message.id)).toEqual(['message-22'])
    finish({ ...page(20, 3), model: '', modelProvider: '', subagents: [] })
    await loading
    expect(state.messages.value.map(message => message.id)).toEqual(['message-20', 'message-21', 'message-22'])
    state.stopPolling()
  })

  it('normalizes the recent preview baseline before applying a non-prefix resumed body', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    gatewayMocks.getRecentThreadDetail.mockResolvedValueOnce({
      ...page(30, 1),
      messages: [
        { id: 'reply', role: 'assistant', text: 'preview text', turnId: 'turn-30', turnIndex: 0, messageType: 'agentMessage' },
        { id: 'cmd', role: 'system', text: 'run', turnId: 'turn-30', turnIndex: 0, messageType: 'commandExecution',
          commandExecution: { command: 'run', cwd: null, status: 'inProgress', aggregatedOutput: 'p'.repeat(100_000), exitCode: null } },
      ],
    })
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.resumeThread.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = state.loadMessages('bounded')
    await flushMicrotasks()
    expect(state.messages.value.find(message => message.id === 'reply')).toMatchObject({ text: 'preview text', turnIndex: 30 })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput).toHaveLength(65_536)
    finish({
      ...page(30, 1), model: '', modelProvider: '', subagents: [],
      messages: [
        { id: 'reply', role: 'assistant', text: 'complete different body', turnId: 'turn-30', turnIndex: 30, messageType: 'agentMessage' },
        { id: 'cmd', role: 'system', text: 'run', turnId: 'turn-30', turnIndex: 30, messageType: 'commandExecution',
          commandExecution: { command: 'run', cwd: null, status: 'completed', aggregatedOutput: 'final output', exitCode: 0 } },
      ],
    })
    await loading
    expect(state.messages.value.find(message => message.id === 'reply')).toMatchObject({ text: 'complete different body', turnIndex: 30 })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution).toMatchObject({ aggregatedOutput: 'final output', status: 'completed' })
    state.stopPolling()
  })

  it('coalesces explicit history reopening with the component latest request but keeps same-thread wakes in history', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 10))
    await state.loadOlderMessages()
    expect(state.selectedThreadIsHistoryWindow.value).toBe(true)
    await state.selectThread('bounded')
    expect(state.selectedThreadIsHistoryWindow.value).toBe(true)
    expect(gatewayMocks.getLatestThreadMessages).not.toHaveBeenCalled()
    state.primeSelectedThread('other')
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const opening = state.selectThread('bounded')
    const componentRequest = state.loadLatestMessages('bounded')
    expect(gatewayMocks.getLatestThreadMessages).toHaveBeenCalledTimes(1)
    finish(page(20, 20))
    await Promise.all([opening, componentRequest])
    expect(state.selectedThreadIsHistoryWindow.value).toBe(false)
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(Array.from({ length: 20 }, (_, index) => index + 20))
    state.stopPolling()
  })

  it('keeps expanded history across scrolling state, duplicate sync and ordinary return to latest', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    state.setThreadReadingHistory('bounded', true)
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 10)).mockResolvedValueOnce(page(0, 10))
    await state.loadOlderMessages()
    await state.loadOlderMessages()
    const indexes = Array.from({ length: 30 }, (_, index) => index)
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(indexes)
    expect(state.hasMoreNewerMessages.value).toBe(false)
    state.setThreadReadingHistory('bounded', false)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(20, 10), model: '', modelProvider: '', subagents: [] })
    await state.loadMessages('bounded', { silent: true, force: true })
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(page(20, 10))
    await state.loadLatestMessages()
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(indexes)
    expect(state.selectedThreadHistoryCapacityReached.value).toBe(false)
    state.stopPolling()
  })

  it.each([false, true])('handles recent expanded history after completion with reading=%s', async (reading) => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    Object.assign(window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout })
    const initial = { ...page(20, 20), model: '', modelProvider: '', subagents: [] }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(initial)
    await state.loadMessages('thread-1')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 10))
    await state.loadOlderMessages()
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(page(20, 20))
    await state.loadLatestMessages('thread-1')
    state.setThreadReadingHistory('thread-1', reading)
    const reads = gatewayMocks.getThreadDetail.mock.calls.length
    const snapshot = { ...page(21, 20), model: '', modelProvider: '', subagents: [] }
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot)
    const params = { threadId: 'thread-1', turnId: 'turn-40' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-40' } } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'message-40', type: 'agentMessage', text: snapshot.messages.at(-1)!.text } } })
    emit({ method: 'turn/completed', params: { ...params, turn: { id: 'turn-40', status: 'completed' } } })
    await vi.advanceTimersByTimeAsync(300)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(reads + (reading ? 0 : 1))
    expect(new Set(state.messages.value.map(message => message.turnId)).size).toBe(reading ? 30 : 20)
    expect(state.selectedThreadIsHistoryWindow.value).toBe(reading)
    state.stopPolling()
  })

  it('keeps a turn larger than the normal budget in expanded history without replacing the latest end', async () => {
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(30, 20), model: '', modelProvider: '', subagents: [] })
    const older = page(20, 10)
    older.messages[5].text = 'x'.repeat(2 * 1024 * 1024)
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(older).mockResolvedValueOnce(page(10, 10))
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    await state.loadOlderMessages()
    await state.loadOlderMessages()
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(Array.from({ length: 40 }, (_, index) => index + 10))
    expect(state.messages.value.find(message => message.turnId === 'turn-25')?.text).toHaveLength(2 * 1024 * 1024)
    expect(gatewayMocks.getOlderThreadMessages.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ['bounded', 'turn-30'], ['bounded', 'turn-20'],
    ])
    state.stopPolling()
  })

  it('keeps manual reading until an explicit successful latest snapshot with new content', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    state.setThreadReadingHistory('bounded', true)
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 10))
    await state.loadOlderMessages()
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(page(30, 20))
    await state.loadLatestMessages()
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(Array.from({ length: 20 }, (_, index) => index + 30))
    state.setThreadReadingHistory('bounded', false)
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(Array.from({ length: 20 }, (_, index) => index + 30))
    state.stopPolling()
  })

  it('pauses at capacity, preserves failed latest reads and releases automatically with new content', async () => {
    const older = page(10, 10)
    older.messages[5].text = 'x'.repeat(8 * 1024 * 1024)
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(older)
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    await state.loadOlderMessages()
    const indexes = Array.from({ length: 14 }, (_, index) => index + 16)
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(indexes)
    expect(state.selectedThreadHistoryCapacityReached.value).toBe(true)
    expect(state.hasMoreOlderMessages.value).toBe(true)
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(page(20, 10))
    await state.loadLatestMessages('bounded')
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(indexes)
    expect(state.selectedThreadHistoryCapacityReached.value).toBe(true)
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenCalledTimes(1)
    gatewayMocks.getLatestThreadMessages.mockRejectedValueOnce(new Error('offline'))
    await expect(state.loadLatestMessages('bounded')).rejects.toThrow('offline')
    expect(state.messages.value.map(message => message.turnIndex)).toEqual(indexes)
    expect(state.selectedThreadHistoryCapacityReached.value).toBe(true)
    gatewayMocks.getLatestThreadMessages.mockResolvedValueOnce(page(20, 20))
    await state.loadLatestMessages('bounded')
    expect(state.selectedThreadHistoryCapacityReached.value).toBe(false)
    expect(state.messages.value[0]?.turnIndex).toBe(20)
    state.stopPolling()
  })

  it('reloads evicted inactive bodies instead of treating an empty cache as loaded', async () => {
    const state = useDesktopState()
    for (let index = 0; index < 5; index += 1) {
      state.primeSelectedThread(`thread-${index}`)
      await state.loadMessages(`thread-${index}`)
    }
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(5)
    state.primeSelectedThread('thread-0')
    await state.ensureThreadMessagesLoaded('thread-0')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(6)
    expect(state.messages.value).toHaveLength(10)
    state.stopPolling()
  })

  it('invalidates an oversized inactive result before the load marks its empty body loaded', async () => {
    const state = useDesktopState()
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    state.primeSelectedThread('oversized')
    const loading = state.loadMessages('oversized')
    await flushMicrotasks()
    state.primeSelectedThread('other')
    const oversized = page(0, 1)
    oversized.messages[0].text = 'x'.repeat(512 * 1024)
    finish({ ...oversized, model: '', modelProvider: '', subagents: [] })
    await loading
    state.primeSelectedThread('oversized')
    await state.ensureThreadMessagesLoaded('oversized')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(state.messages.value).toHaveLength(10)
    state.stopPolling()
  })

  it('waits out an evicted in-flight request and reloads the selected thread once', async () => {
    const state = useDesktopState()
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    state.primeSelectedThread('old')
    const oldLoad = state.loadMessages('old')
    await flushMicrotasks()
    for (let index = 0; index < 4; index += 1) {
      state.primeSelectedThread(`thread-${index}`)
      await state.loadMessages(`thread-${index}`)
    }
    state.primeSelectedThread('old')
    const restoring = state.loadMessages('old')
    finish({ ...page(0, 1), model: '', modelProvider: '', subagents: [] })
    await oldLoad
    await restoring
    expect(state.messages.value).toHaveLength(10)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(6)
    state.stopPolling()
  })

  it('keeps the old reading window when latest hydration fails', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 10))
    await state.loadOlderMessages()
    gatewayMocks.getLatestThreadMessages.mockRejectedValueOnce(new Error('offline'))
    await expect(state.loadLatestMessages()).rejects.toThrow('offline')
    expect(state.messages.value[0].turnIndex).toBe(10)
    expect(state.isLoadingNewerMessages.value).toBe(false)
    state.stopPolling()
  })

  it('batches live command deltas while keeping a bounded tail and flushes completion immediately', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    vi.useFakeTimers()
    const params = { threadId: 'thread-1', turnId: 'turn-1' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-1' } } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'long command' } } })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'x'.repeat(100_000) } })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput).toBe('')
    vi.advanceTimersByTime(50)
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution).toMatchObject({
      aggregatedOutput: 'x'.repeat(65_536), outputOffset: 34_464, outputTotalLength: 100_000, outputTruncated: true,
    })
    for (let index = 0; index < 10; index += 1) {
      emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'y' } })
    }
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.outputTotalLength).toBe(100_000)
    vi.advanceTimersByTime(50)
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution).toMatchObject({
      outputOffset: 34_474, outputTotalLength: 100_010,
    })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput.endsWith('y'.repeat(10))).toBe(true)
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'z'.repeat(200_000) } })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution).toMatchObject({
      aggregatedOutput: 'z'.repeat(65_536), outputOffset: 234_474, outputTotalLength: 300_010,
    })
    emit({ method: 'item/commandExecution/outputDelta', params: { ...params, itemId: 'cmd', delta: 'tail' } })
    emit({ method: 'item/completed', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'long command', aggregatedOutput: `${'x'.repeat(100_000)}${'y'.repeat(10)}${'z'.repeat(200_000)}tail`, status: 'completed', exitCode: 0 } } })
    expect(state.messages.value.find(message => message.id === 'cmd')?.commandExecution?.aggregatedOutput.endsWith('tail')).toBe(true)
    const completed = state.messages.value.find(message => message.id === 'cmd')?.commandExecution
    expect(completed?.status).toBe('completed')
    emit({ method: 'item/started', params: { ...params, item: { id: 'cmd', type: 'commandExecution', command: 'long command' } } })
    expect(state.messages.value.filter(message => message.id === 'cmd').map(message => message.commandExecution)).toEqual([completed])
    state.stopPolling()
  })

  it('advances the live turn watermark even when loaded turns have no renderable messages', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...page(50, 10), messages: [], model: '', modelProvider: '', subagents: [],
    })
    await state.loadMessages('thread-1')
    const params = { threadId: 'thread-1', turnId: 'next-turn' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'next-turn' } } })
    emit({ method: 'item/started', params: { ...params, item: { id: 'next-command', type: 'commandExecution', command: 'pwd' } } })
    expect(state.messages.value.find(message => message.id === 'next-command')?.turnIndex).toBe(60)
    state.stopPolling()
  })

  it('coalesces token persistence and flushes the latest usage on pagehide', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    const callbacks = new Map<string, () => void>()
    window.addEventListener = vi.fn((event: string, handler: EventListenerOrEventListenerObject) => { callbacks.set(event, handler as () => void) }) as typeof window.addEventListener
    window.removeEventListener = vi.fn()
    state.stopPolling()
    state.startPolling()
    const key = 'codex-web-local.thread-token-usage.v1'
    emit(tokenUsageNotification('thread-1', 'turn-1', 100, 10))
    emit(tokenUsageNotification('thread-1', 'turn-1', 200, 20))
    expect(window.localStorage.getItem(key)).toBeNull()
    vi.advanceTimersByTime(500)
    expect(JSON.parse(window.localStorage.getItem(key) ?? '{}')['thread-1'].total.outputTokens).toBe(200)
    emit(tokenUsageNotification('thread-1', 'turn-1', 300, 30))
    callbacks.get('pagehide')?.()
    expect(JSON.parse(window.localStorage.getItem(key) ?? '{}')['thread-1'].total.outputTokens).toBe(300)
    state.stopPolling()
  })

  it('advances older cursors through turns with no renderable messages', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce({ ...page(10, 10), messages: [] })
    await state.loadOlderMessages()
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce({ ...page(0, 10), messages: [] })
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadMessages.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ['bounded', 'turn-20'], ['bounded', 'turn-10'],
    ])
    expect(state.hasMoreOlderMessages.value).toBe(false)
    expect(state.messages.value).toHaveLength(10)
    state.stopPolling()
  })

  it('advances newer cursors through turns with no renderable messages', async () => {
    const state = useDesktopState()
    state.primeSelectedThread('bounded')
    await state.loadMessages('bounded')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 10))
    await state.loadOlderMessages()
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(0, 10))
    await state.loadOlderMessages()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(40, 10), model: '', modelProvider: '', subagents: [] })
    await state.loadMessages('bounded', { silent: true, force: true })
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce({ ...page(30, 10, true), messages: [] })
    await state.loadNewerMessages()
    gatewayMocks.getNewerThreadMessages.mockResolvedValueOnce({ ...page(40, 10, true), messages: [] })
    await state.loadNewerMessages()
    expect(gatewayMocks.getNewerThreadMessages.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ['bounded', 'turn-29'], ['bounded', 'turn-39'],
    ])
    expect(state.messages.value).toHaveLength(30)
    state.stopPolling()
  })

  it('does not let an old idle latest response clear a newly started command', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    let finish: (value: unknown) => void = () => {}
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = state.loadLatestMessages()
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'new-turn' } } })
    emit({ method: 'item/started', params: { threadId: 'thread-1', turnId: 'new-turn', item: { id: 'new-command', type: 'commandExecution', command: 'still running' } } })
    finish(page(20, 10))
    await loading
    expect(state.selectedThread.value?.inProgress).toBe(true)
    expect(state.messages.value.find(message => message.id === 'new-command')?.commandExecution?.status).toBe('inProgress')
    state.stopPolling()
  })

  it.each(['detail', 'latest'] as const)('flushes pending agent deltas before %s hydration deduplicates them', async (kind) => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn-30' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-30' } } })
    let finish: (value: unknown) => void = () => {}
    const api = kind === 'detail' ? gatewayMocks.getThreadDetail : gatewayMocks.getLatestThreadMessages
    api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const loading = kind === 'detail' ? state.loadMessages('thread-1', { force: true }) : state.loadLatestMessages()
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'partial answer' } })
    finish({
      ...page(30, 1), model: '', modelProvider: '', subagents: [], inProgress: true, activeTurnId: 'turn-30',
      messages: [{ id: 'reply', role: 'assistant', text: 'partial answer', turnId: 'turn-30', turnIndex: 30, messageType: 'agentMessage' }],
    })
    await loading
    vi.advanceTimersByTime(50)
    expect(state.messages.value.filter(message => message.id === 'reply')).toHaveLength(1)
    state.stopPolling()
  })

  it('does not revive pending reasoning after idle hydration or agent output', async () => {
    vi.useFakeTimers()
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    const params = { threadId: 'thread-1', turnId: 'turn-30' }
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-30' } } })
    emit({ method: 'item/reasoning/summaryTextDelta', params: { ...params, itemId: 'reasoning', delta: 'old reasoning' } })
    await state.loadMessages('thread-1', { force: true })
    vi.advanceTimersByTime(50)
    expect(state.selectedLiveOverlay.value?.reasoningText ?? '').toBe('')
    emit({ method: 'turn/started', params: { ...params, turn: { id: 'turn-30' } } })
    emit({ method: 'item/reasoning/summaryTextDelta', params: { ...params, itemId: 'reasoning', delta: 'superseded reasoning' } })
    emit({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'reply', delta: 'answer' } })
    vi.advanceTimersByTime(50)
    expect(state.selectedLiveOverlay.value?.reasoningText ?? '').toBe('')
    state.stopPolling()
  })

  it('keeps a locally pending send running when an earlier idle latest snapshot arrives', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    let finishLatest: (value: unknown) => void = () => {}
    let finishSend: (value: string) => void = () => {}
    gatewayMocks.getLatestThreadMessages.mockImplementationOnce(() => new Promise(resolve => { finishLatest = resolve }))
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise(resolve => { finishSend = resolve }))
    const loading = state.loadLatestMessages()
    const sending = state.sendMessageToSelectedThread('new question')
    await flushMicrotasks()
    finishLatest(page(20, 10))
    await loading
    expect(state.selectedThread.value?.inProgress).toBe(true)
    finishSend('turn-30')
    await sending
    state.stopPolling()
  })

  it('exposes return-to-latest as soon as a new turn starts while reading history', async () => {
    const { state, emit } = await setupTurnLifecycleNotificationState('thread-1')
    await state.loadMessages('thread-1')
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 10))
    await state.loadOlderMessages()
    expect(state.hasMoreNewerMessages.value).toBe(false)
    emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'new-turn' } } })
    expect(state.hasMoreNewerMessages.value).toBe(true)
    state.stopPolling()
  })

  it('selects a verified fork before admitting a turn larger than the inactive cache budget', async () => {
    const { state } = await setupTurnLifecycleNotificationState('thread-1')
    const oversized = page(0, 1)
    oversized.messages[0].text = 'x'.repeat(512 * 1024)
    gatewayMocks.forkThread.mockResolvedValueOnce({ threadId: 'large-fork', cwd: '/tmp/project', model: '' })
    gatewayMocks.renameThread.mockResolvedValueOnce(undefined)
    const readDetail = async (threadId: string) => {
      if (threadId === 'thread-1') return { ...page(0, 1), model: '', modelProvider: '', subagents: [] }
      if (threadId === 'large-fork') return { ...oversized, model: '', modelProvider: '', subagents: [] }
      throw new Error(`Unexpected thread detail request: ${threadId}`)
    }
    gatewayMocks.getThreadDetail.mockImplementationOnce(readDetail).mockImplementationOnce(readDetail)
    expect(await state.forkThreadFromTurn('thread-1', 'turn-0')).toBe('large-fork')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadDetail).toHaveBeenNthCalledWith(1, 'thread-1')
    expect(gatewayMocks.getThreadDetail).toHaveBeenNthCalledWith(2, 'large-fork')
    expect(gatewayMocks.forkThread).toHaveBeenCalledExactlyOnceWith('thread-1', { lastTurnId: 'turn-0' })
    expect(state.selectedThreadId.value).toBe('large-fork')
    expect(state.messages.value[0]?.turnId).toBe('turn-0')
    expect(state.messages.value[0]?.text).toHaveLength(512 * 1024)
    expect(state.error.value).toBe('')
    state.stopPolling()
  })
})
