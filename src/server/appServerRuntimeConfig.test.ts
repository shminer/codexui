import { describe, expect, it } from 'vitest'
import { buildAppServerArgs } from './appServerRuntimeConfig'

describe('app-server runtime config', () => {
  it('enables structured user questions in Default mode', () => {
    const args = buildAppServerArgs()
    const index = args.indexOf('features.default_mode_request_user_input=true')
    expect(args[index - 1]).toBe('-c')
  })

  it('disables Codex memories by default for spawned app-server processes', () => {
    const args = buildAppServerArgs()
    const featureIndex = args.indexOf('features.memories=false')

    expect(featureIndex).toBeGreaterThan(0)
    expect(args[featureIndex - 1]).toBe('-c')
  })

  it('can enable Codex memories through runtime configuration', () => {
    process.env.CODEXUI_MEMORIES = 'true'
    try {
      const args = buildAppServerArgs()
      const featureIndex = args.indexOf('features.memories=true')

      expect(featureIndex).toBeGreaterThan(0)
      expect(args[featureIndex - 1]).toBe('-c')
      expect(args).not.toContain('features.memories=false')
    } finally {
      delete process.env.CODEXUI_MEMORIES
    }
  })
})
