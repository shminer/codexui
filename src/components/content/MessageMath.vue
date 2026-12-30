<template>
  <span v-if="html" class="message-math" :class="{ 'message-math-display': display }" v-html="html" />
  <span v-else class="message-math-source">{{ source }}</span>
</template>

<script lang="ts">
import { BoundedRenderCache } from './boundedRenderCache'

const cache = new BoundedRenderCache<string, string>()
function loadMath() {
  return Promise.all([import('katex'), import('katex/dist/katex.min.css?inline')])
}
let loader: ReturnType<typeof loadMath> | undefined

async function renderMath(doc: Document, latex: string, displayMode: boolean) {
  const [{ default: katex }, { default: css }] = await (loader ??= loadMath().catch(error => {
    loader = undefined
    throw error
  }))
  // A side conversation can attach to a fresh document after the first formula loads.
  if (!doc.head.querySelector('style[data-chat-katex]')) {
    const style = doc.createElement('style')
    style.dataset.chatKatex = ''
    style.textContent = css
    doc.head.append(style)
  }
  const key = (displayMode ? 'block:' : 'inline:') + latex
  const cached = cache.get(key)
  if (cached) {
    cache.touch(key)
    return cached
  }
  const output = katex.renderToString(latex, { displayMode, trust: false, throwOnError: true, maxSize: 20 })
  cache.set(key, output)
  return output
}
</script>

<script setup lang="ts">
import { ref, watchEffect } from 'vue'

const props = defineProps<{ source: string; latex: string; display: boolean; ownerDocument?: Document }>()
const html = ref('')
watchEffect((cleanup) => {
  let current = true
  cleanup(() => { current = false })
  html.value = ''
  void renderMath(props.ownerDocument ?? document, props.latex, props.display)
    .then(result => { if (current) html.value = result })
    .catch(() => { /* Keep the original Markdown visible. */ })
})
</script>

<style scoped>
.message-math {
  display: inline-block;
  vertical-align: middle;
  max-width: 100%;
  overflow-x: auto;
  white-space: nowrap;
  text-transform: none;
  letter-spacing: normal;
}
.message-math-display {
  display: block;
  min-width: 0;
}
.message-math-display :deep(.katex-display) {
  width: max-content;
  min-width: 100%;
  margin: 0.5em auto;
}
.message-math-source {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
