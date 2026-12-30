<template>
  <header>
    <div class="actions">
      <a :href="file.parentUrl" title="返回目录" aria-label="返回目录"><ArrowLeft /></a>
      <strong :title="file.path">{{ name }}</strong>
      <a :href="file.rawUrl" target="_blank" rel="noopener" title="查看原文件" aria-label="查看原文件"><FileText /></a>
      <a :href="file.downloadUrl" download title="下载已保存的文件" aria-label="下载" @click="download"><Download /></a>
      <button v-if="!file.readOnly" class="save" :disabled="!dirty || saving" @click="save"><Save />保存</button>
    </div>
    <div class="modes">
      <div role="group" aria-label="显示模式">
        <button :aria-pressed="!sourceMode" @click="switchMode(false)"><BookOpen />{{ file.readOnly ? '预览' : '预览编辑' }}</button>
        <button :aria-pressed="sourceMode" @click="switchMode(true)"><CodeXml />源码</button>
      </div>
      <span role="status">{{ status }}</span>
    </div>
  </header>
  <div v-if="warning" role="alert" class="warning">{{ warning }}</div>
  <SourceEditor v-if="sourceMode" ref="active" :source="draft" :read-only="file.readOnly" :dark="dark" @dirty="changed" />
  <RichEditor v-else ref="active" :source="documentParts.body" :read-only="file.readOnly" :cwd="file.cwd"
    :dark="dark" @dirty="changed" @error="fallback" />
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onErrorCaptured, ref } from 'vue'
import { ArrowLeft, BookOpen, CodeXml, Download, FileText, Save } from '@lucide/vue'
import { getPathLeafName } from '../pathUtils'
import { splitMarkdown, type MarkdownFile } from './fileContent'

const RichEditor = defineAsyncComponent(() => import('./RichEditor.vue'))
const SourceEditor = defineAsyncComponent(() => import('./SourceEditor.vue'))
const { file } = defineProps<{ file: MarkdownFile }>()
const name = getPathLeafName(file.path)
const active = ref<{ getMarkdown(): string }>()
const draft = ref(file.content)
const documentParts = computed(() => splitMarkdown(draft.value))
const sourceMode = ref(file.sourceMode)
const saving = ref(false)
const dirty = ref(false)
const warning = ref('')
let saved = file.content
let revision = 0
let edited = false
const status = computed(() => file.readOnly ? '只读' : saving.value ? '保存中…' : dirty.value ? '未保存' : '已保存')

function changed() {
  if (file.readOnly) return
  edited = dirty.value = true
  revision++
}

function snapshot(): string | undefined {
  if (!edited) return draft.value
  try {
    const text = active.value?.getMarkdown()
    if (typeof text !== 'string') throw new Error()
    return sourceMode.value ? text : documentParts.value.merge(text)
  } catch {
    warning.value = '无法导出当前修改，请检查内容后重试。'
  }
}

function switchMode(source: boolean) {
  if (source === sourceMode.value) return
  const text = snapshot()
  if (text === undefined) return
  draft.value = text
  dirty.value = text !== saved
  edited = false
  warning.value = ''
  sourceMode.value = source
}

function fallback(message: string) {
  if (!edited && !sourceMode.value) {
    sourceMode.value = true
    warning.value = message + '，已切换到源码。'
  } else warning.value = message
}
onErrorCaptured(() => {
  fallback('编辑器加载或渲染失败')
  return false
})

async function save() {
  if (file.readOnly || saving.value || !dirty.value) return
  const text = snapshot()
  if (text === undefined) return
  if (text === saved) {
    dirty.value = false
    return
  }
  const submitted = revision
  saving.value = true
  warning.value = ''
  try {
    const response = await fetch(file.saveUrl, {
      method: 'PUT', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: text,
    })
    if (response.status === 413) {
      warning.value = '保存失败，文件超过 10 MB。'
      return
    }
    if (!response.ok || !(await response.json()).ok) throw new Error()
    saved = text
    dirty.value = revision !== submitted
  } catch {
    warning.value = '保存失败，修改已保留。请检查连接与写入权限后重试。'
  } finally {
    saving.value = false
  }
}

function download(event: Event) {
  if (dirty.value && !confirm('下载磁盘上的版本？本次未保存的修改不会包含在内。')) event.preventDefault()
}
function beforeLeave(event: BeforeUnloadEvent) {
  if (!dirty.value && !saving.value) return
  event.preventDefault()
  event.returnValue = true
}
function shortcut(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (!document.querySelector('dialog[open]')) void save()
  }
}

const media = matchMedia('(prefers-color-scheme: dark)')
const dark = ref(false)
function applyTheme() {
  let preference = 'system'
  try { preference = localStorage.getItem('codex-web-local.dark-mode.v1') ?? preference } catch { /* system */ }
  dark.value = preference === 'dark' || (preference !== 'light' && media.matches)
  document.documentElement.classList.toggle('dark', dark.value)
}
applyTheme()
media.addEventListener('change', applyTheme)
window.addEventListener('storage', applyTheme)
window.addEventListener('keydown', shortcut, true)
window.addEventListener('beforeunload', beforeLeave)
onBeforeUnmount(() => {
  media.removeEventListener('change', applyTheme)
  window.removeEventListener('storage', applyTheme)
  window.removeEventListener('keydown', shortcut, true)
  window.removeEventListener('beforeunload', beforeLeave)
})
</script>

<style>
:root {
  color-scheme: light;
  --md-bg: #fff; --md-fg: #202328; --md-muted: #626b78;
  --md-border: #dfe2e7; --md-hover: #f0f2f5; --md-accent: #1765c2;
}
:root.dark {
  color-scheme: dark;
  --md-bg: #191a1d; --md-fg: #e7e7ea; --md-muted: #b0b3ba;
  --md-border: #393b41; --md-hover: #2c2e32; --md-accent: #85bbff;
}
body { margin: 0; background: var(--md-bg); color: var(--md-fg); font: 14px system-ui,sans-serif; }
#app { display: flex; flex-direction: column; height: 100vh; height: 100dvh; box-sizing: border-box;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
</style>
<style scoped>
header { display: flex; justify-content: space-between; padding: 6px 16px; border-bottom: 1px solid var(--md-border); }
.actions, .modes, [role=group], button, a { display: flex; align-items: center; gap: 5px; }
.actions { min-width: 0; flex: 1; }
strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; }
a, button { flex-shrink: 0; color: inherit; background: transparent; border: none; border-radius: 6px;
  justify-content: center; cursor: pointer; font: inherit; min-width: 40px; min-height: 38px; padding: 0 10px; box-sizing: border-box; }
a:hover, button:hover { background: var(--md-hover); }
svg { width: 18px; height: 18px; }
.save { background: #145dbc; color: white; margin-right: 12px; }
.save:hover { background: #104e9e; }
.save:disabled { color: var(--md-muted); background: var(--md-hover); cursor: default; }
[role=group] { background: var(--md-hover); border-radius: 7px; padding: 3px; }
[role=group] button { min-height: 32px; }
button[aria-pressed=true] { background: var(--md-bg); box-shadow: 0 1px 3px #0002; color: var(--md-accent); }
[role=status] { min-width: 64px; text-align: right; color: var(--md-muted); font-size: 13px; }
.warning { padding: 8px 16px; border-bottom: 1px solid var(--md-border); color: #b04715; }
:root.dark .warning { color: #ffbc81; }
@media(max-width: 690px) {
  header { flex-direction: column; padding: 3px 8px 6px; gap: 3px; }
  .modes { justify-content: space-between; }
  a, button { min-width: 44px; min-height: 44px; padding: 0 7px; }
  [role=group] button { min-height: 38px; }
  .save { margin: 0; }
}
</style>
