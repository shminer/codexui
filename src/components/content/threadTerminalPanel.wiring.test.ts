import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

describe('ThreadTerminalPanel floating terminal wiring', () => {
  it('handles focus once for all shortcuts and keeps touch navigation away from the input', async () => {
    const source = await readFile(new URL('./ThreadTerminalPanel.vue', import.meta.url), 'utf8')
    expect(source).toMatch(/class="thread-terminal-shortcuts"[^>]*@pointerdown.prevent @click="onShortcutClick"/u)
    expect(source).toContain("pointer ? pointer === 'mouse' : event.detail === 0")
    const handlers = source.slice(source.indexOf('function toggleCtrlShortcut('), source.indexOf('function sendTerminalInput('))
    expect(handlers).toContain('function onVirtualTerminalKey(')
    expect(handlers).not.toContain('.focus(')
  })

  it('keeps the terminal draggable, resizable, and equipped with one-shot shortcuts', async () => {
    const source = await readFile(new URL('./ThreadTerminalPanel.vue', import.meta.url), 'utf8')

    expect(source).toMatch(/<Teleport to="body">\s*<section\s+class="thread-terminal-panel"/u)
    expect(source).toContain('thread-terminal-shortcuts')
    expect(source).toContain('class="thread-terminal-arrows"')
    expect(source).toContain('grid grid-cols-5')
    expect(source).toContain('col-span-full grid grid-cols-4')
    expect(source).toContain('onTerminalHeaderPointerDown')
    expect(source).toContain('class="thread-terminal-drag-handle"')
    expect(source).toContain('@pointerdown.stop="onTerminalHeaderPointerDown"')
    expect(source).toMatch(/\.thread-terminal-drag-handle\s*\{[\s\S]*touch-action:\s*none/u)
    expect(source).toContain('onTerminalResizePointerDown')
    expect(source).toContain('ctrlShortcutArmed.value = false')
    expect(source).toContain('terminalCtrlKeyboardInput(data)')
    expect(source).toContain('terminalVirtualKeyInput(key, false)')
    expect(source).toContain("terminal.buffer.active.type === 'normal' && !ctrlShortcutArmed.value")
    expect(source).toContain("terminal.scrollPages(key === 'pageUp' ? -1 : 1)")
    expect(source).toContain('lastResizedTerminalGrid')
    expect(source).toContain('setPointerCapture(event.pointerId)')
    expect(source).toContain('lostpointercapture')
    expect(source).toContain("window.addEventListener('blur', onTerminalWindowBlur)")
  })

  it('activates the selected terminal before its attach response and ignores stale responses', async () => {
    const source = await readFile(new URL('./ThreadTerminalPanel.vue', import.meta.url), 'utf8')

    expect(source).toMatch(/function onSelectTab\(tabId: string\): void \{[\s\S]*activeSessionId\.value = tabId[\s\S]*terminal\?\.clear\(\)[\s\S]*attachToThread\(false, tabId\)/u)
    expect(source).toContain('let latestAttachRequest = 0')
    expect(source).toContain('if (requestId !== latestAttachRequest) return')
  })
})
