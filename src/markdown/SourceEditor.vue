<template>
  <div ref="host" class="md-source" />
</template>

<script setup lang="ts">
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import ace from 'ace-builds'
import 'ace-builds/src-noconflict/mode-markdown'
import 'ace-builds/src-noconflict/theme-tomorrow_night'
import 'ace-builds/src-noconflict/theme-textmate'

const props = defineProps<{
  source: string
  readOnly: boolean
  dark: boolean
  positionState: { scrollTop: number; row: number; column: number }
}>()
const emit = defineEmits<{ dirty: [] }>()
const host = ref<HTMLElement>()
let editor: ace.Ace.Editor | undefined

function theme() {
  editor?.setTheme(props.dark ? 'ace/theme/tomorrow_night' : 'ace/theme/textmate')
}

onMounted(() => {
  editor = ace.edit(host.value!)
  editor.setOptions({ useWorker: false, readOnly: props.readOnly, wrap: true, fontSize: 16, showPrintMargin: false })
  editor.session.setMode('ace/mode/markdown')
  editor.setValue(props.source, -1)
  editor.moveCursorTo(props.positionState.row, props.positionState.column)
  editor.clearSelection()
  editor.session.on('change', () => emit('dirty'))
  theme()
})
onDeactivated(() => {
  if (!editor) return
  Object.assign(props.positionState, editor.getCursorPosition(), { scrollTop: editor.session.getScrollTop() })
})
onActivated(() => {
  editor?.resize(true)
  editor?.session.setScrollTop(props.positionState.scrollTop)
})
watch(() => props.dark, theme)
onBeforeUnmount(() => editor?.destroy())
defineExpose({ getMarkdown: () => editor?.getValue() ?? props.source })
</script>

<style scoped>
.md-source { flex: 1; min-height: 0; }
</style>
