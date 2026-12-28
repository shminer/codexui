import { describe, expect, it } from 'vitest'
import { isAllowedRpcMethod, isDisabledRoute } from './featureGate'

describe('safe feature gate', () => {
  it('allows the thread RPC methods needed by the mobile client', () => {
    expect(isAllowedRpcMethod('thread/read')).toBe(true)
    for (const method of ['thread/search', 'thread/searchOccurrences', 'thread/turns/list', 'thread/items/list', 'thread/unarchive', 'thread/delete']) {
      expect(isAllowedRpcMethod(method)).toBe(true)
    }
    expect(isAllowedRpcMethod('fs/writeFile')).toBe(false)
    expect(isAllowedRpcMethod('thread/resume')).toBe(true)
    expect(isAllowedRpcMethod('thread/revert')).toBe(true)
    expect(isAllowedRpcMethod('thread/inject_items')).toBe(true)
    expect(isAllowedRpcMethod('thread/unsubscribe')).toBe(true)
    expect(isAllowedRpcMethod('thread/section/move')).toBe(true)
    expect(isAllowedRpcMethod('thread/goal/get')).toBe(true)
    expect(isAllowedRpcMethod('thread/goal/set')).toBe(true)
    expect(isAllowedRpcMethod('thread/goal/clear')).toBe(true)
    expect(isAllowedRpcMethod('threadSection/list')).toBe(true)
    expect(isAllowedRpcMethod('turn/start')).toBe(true)
    expect(isAllowedRpcMethod('turn/steer')).toBe(true)
  })

  it('rejects raw or integration RPC methods outside the allowlist', () => {
    expect(isAllowedRpcMethod('command/exec')).toBe(false)
    expect(isAllowedRpcMethod('thread/rollback')).toBe(false)
    expect(isAllowedRpcMethod('composio/connect')).toBe(false)
  })

  it('blocks risky integration and mutation route prefixes', () => {
    expect(isDisabledRoute('POST', '/codex-api/composio/connect')).toBe(true)
    expect(isDisabledRoute('POST', '/codex-api/telegram/config')).toBe(true)
    expect(isDisabledRoute('POST', '/codex-api/skills/install')).toBe(true)
    expect(isDisabledRoute('GET', '/codex-api/thread-turns')).toBe(false)
  })
})
