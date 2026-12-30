<template>
  <div v-if="editor && !readOnly" class="rich-tools" role="group" aria-label="编辑工具">
    <div class="buttons">
      <button v-for="(tool, index) in tools" :key="tool.label" type="button" :title="tool.label" :aria-label="tool.label"
        :class="{ secondary: index >= 6 }" :aria-pressed="tool.active" @mousedown.prevent @click="tool.run">
        <component :is="tool.icon" :size="18" />
      </button>
    </div>
    <button class="more" type="button" title="更多工具" aria-label="更多工具" @mousedown.prevent @click="more?.showModal()">
      <Ellipsis :size="20" />
    </button>
    <dialog ref="more" aria-label="更多工具" @click.self="more?.close()">
      <div class="tool-menu">
        <button v-for="tool in tools.slice(6)" :key="tool.label" type="button" :aria-pressed="tool.active"
          @click="more?.close(); tool.run()">
          <component :is="tool.icon" :size="18" />{{ tool.label }}
        </button>
        <button type="button" @click="more?.close()"><X :size="18" />关闭</button>
      </div>
    </dialog>
  </div>
  <div ref="viewport" class="rich-document" @scroll.passive="rememberScroll">
    <EditorContent v-if="editor" :editor="editor" />
  </div>
  <RichEditDialog v-if="editor && !readOnly" ref="dialog" :editor="editor" :cwd="cwd"/>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'
import { Editor, EditorContent } from '@tiptap/vue-3'
import { getMarkRange, type NodeViewRenderer } from '@tiptap/core'
import {
  Bold, Code, CodeXml, Columns3, Ellipsis, Heading, Image, Italic, Link, List, ListChecks, ListOrdered, Minus,
  Quote, Redo2, Rows3, Sigma, SquareFunction, Strikethrough, Table, Tag, Trash2, Undo2, Workflow, X,
  TableColumnsSplit, TableRowsSplit, type LucideIcon,
} from '@lucide/vue'
import { renderMermaid } from './mermaidRenderer'
import { openDocument, richExtensions, type PreviewType } from './richDocument'
import RichEditDialog from './RichEditDialog.vue'

const props = defineProps<{
  source: string
  cwd: string
  readOnly: boolean
  dark: boolean
  positionState: { scrollTop: number; from: number; to: number }
}>()
const emit = defineEmits<{ dirty: []; error: [message: string] }>()
const editor = shallowRef<Editor>()
const dialog = ref<InstanceType<typeof RichEditDialog>>()
const viewport = ref<HTMLElement>()
const more = ref<HTMLDialogElement>()
const labels = { inlineMath: '行内公式', blockMath: '独立公式', mermaid: 'Mermaid 图表', language: '代码块语言' }
type OpenDialog = InstanceType<typeof RichEditDialog>['open']
const edit = (...args: Parameters<OpenDialog>) => dialog.value?.open(...args)
let serialize: ReturnType<ReturnType<typeof openDocument>['serializer']>

const visibility = new WeakMap<Element, (visible: boolean) => void>()
const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
  for (const entry of entries) visibility.get(entry.target)?.(entry.isIntersecting)
}, { rootMargin: '400px' })

const preview: NodeViewRenderer = ({ node, getPos }) => {
  const kind = node.type.name as PreviewType
  const source = node.attrs.value as string
  const dom = document.createElement(kind === 'inlineMath' ? 'span' : 'div')
  dom.className = 'md-preview ' + kind
  dom.textContent = source
  if (!props.readOnly) {
    dom.tabIndex = 0
    dom.setAttribute('role', 'button')
    dom.title = '编辑' + labels[kind]
    dom.onclick = () => edit(kind, source, getPos())
    dom.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        dom.click()
      }
    }
  }
  const near = ref(!observer)
  visibility.set(dom, visible => { near.value = visible })
  observer?.observe(dom)
  let rendered: boolean | undefined
  const stop = watch(() => near.value ? kind === 'mermaid' && props.dark : null, async (dark, _, cleanup) => {
    if (dark === null || dark === rendered) return
    let current = true
    cleanup(() => { current = false })
    try {
      if (kind === 'mermaid') {
        const svg = await renderMermaid(source, dark, () => current)
        if (current && svg) dom.innerHTML = svg
      } else {
        const [{ default: katex }] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')])
        if (current) katex.render(source, dom, { displayMode: kind === 'blockMath', trust: false, maxSize: 20 })
      }
      if (current) rendered = dark
    } catch {
      if (current) dom.textContent = source
    }
  }, { immediate: true })
  return {
    dom, ignoreMutation: () => true, stopEvent: () => true,
    destroy() {
      observer?.unobserve(dom)
      visibility.delete(dom)
      stop()
    },
  }
}

type Tool = { icon: LucideIcon; label: string; run: () => void; active?: boolean }
const tools = computed<Tool[]>(() => {
  const e = editor.value
  if (!e) return []
  const chain = () => e.chain().focus()
  const heading = Number(e.getAttributes('heading').level || 0)
  return [
    { icon: Undo2, label: '撤销', run: () => chain().undo().run() },
    { icon: Redo2, label: '重做', run: () => chain().redo().run() },
    { icon: Heading, label: '切换标题级别', active: !!heading, run: () => heading === 6 ? chain().setParagraph().run() : chain().setHeading({ level: (heading + 1) as 1 | 2 | 3 | 4 | 5 | 6 }).run() },
    { icon: Bold, label: '加粗', active: e.isActive('bold'), run: () => chain().toggleBold().run() },
    { icon: Italic, label: '斜体', active: e.isActive('italic'), run: () => chain().toggleItalic().run() },
    { icon: Strikethrough, label: '删除线', active: e.isActive('strike'), run: () => chain().toggleStrike().run() },
    { icon: List, label: '无序列表', active: e.isActive('bulletList'), run: () => chain().toggleBulletList().run() },
    { icon: ListOrdered, label: '有序列表', active: e.isActive('orderedList'), run: () => chain().toggleOrderedList().run() },
    { icon: ListChecks, label: '任务列表', active: e.isActive('taskList'), run: () => chain().toggleTaskList().run() },
    { icon: Quote, label: '引用', active: e.isActive('blockquote'), run: () => chain().toggleBlockquote().run() },
    { icon: Code, label: '行内代码', active: e.isActive('code'), run: () => chain().toggleCode().run() },
    { icon: CodeXml, label: '代码块', active: e.isActive('codeBlock'), run: () => chain().toggleCodeBlock().run() },
    ...(e.isActive('codeBlock') ? [
      { icon: Tag, label: labels.language, run: () => edit('language', e.getAttributes('codeBlock').language ?? '') },
    ] : []),
    { icon: Link, label: '链接', active: e.isActive('link'), run: () => edit('link') },
    { icon: Image, label: '图片', run: () => edit('image') },
    { icon: Table, label: '插入表格', run: () => chain().insertTable().run() },
    ...(e.isActive('table') ? [
      { icon: Rows3, label: '增加行', run: () => chain().addRowAfter().run() },
      { icon: Columns3, label: '增加列', run: () => chain().addColumnAfter().run() },
      { icon: TableRowsSplit, label: '删除行', run: () => chain().deleteRow().run() },
      { icon: TableColumnsSplit, label: '删除列', run: () => chain().deleteColumn().run() },
      { icon: Trash2, label: '删除表格', run: () => chain().deleteTable().run() },
    ] : []),
    { icon: Minus, label: '分隔线', run: () => chain().setHorizontalRule().run() },
    { icon: Sigma, label: labels.inlineMath, run: () => edit('inlineMath') },
    { icon: SquareFunction, label: labels.blockMath, run: () => edit('blockMath') },
    { icon: Workflow, label: labels.mermaid, run: () => edit('mermaid', 'flowchart LR\n  A --> B') },
  ]
})

onMounted(() => {
  try {
    const extensions = richExtensions(props.cwd, preview)
    const document = openDocument(props.source, extensions)
    const instance: Editor = new Editor({
      extensions, content: document.doc, editable: !props.readOnly, enableContentCheck: true,
      onContentError({ error }) { throw error },
      onUpdate() { if (!props.readOnly) emit('dirty') },
      editorProps: {
        attributes: { 'aria-label': 'Markdown 正文' },
        handleDOMEvents: {
          click(view, event) {
            const target = event.target
            if (!(target instanceof Element) || !view.editable || event.metaKey || event.ctrlKey) return false
            const image = target.closest('img')
            const anchor = target.closest('a[href]')
            if (image) {
              const pos = view.posAtDOM(image, 0)
              if (view.state.doc.nodeAt(pos)?.type.name !== 'image') return false
              instance.commands.setNodeSelection(pos)
              edit('image')
            } else if (anchor) {
              const pos = view.posAtDOM(anchor, 0)
              const range = getMarkRange(view.state.doc.resolve(pos), view.state.schema.marks.link)
              if (!range) return false
              instance.commands.setTextSelection(range)
              edit('link')
            } else return false
            event.preventDefault()
            return true
          },
        },
      },
    })
    serialize = document.serializer(instance.state.doc)
    editor.value = instance
  } catch (failure) {
    emit('error', failure instanceof Error ? failure.message : '预览加载失败')
  }
})
function rememberScroll() {
  if (viewport.value?.isConnected) props.positionState.scrollTop = viewport.value.scrollTop
}
onDeactivated(() => {
  const selection = editor.value?.state.selection
  if (selection) Object.assign(props.positionState, { from: selection.from, to: selection.to })
  more.value?.close()
})
onActivated(async () => {
  await nextTick()
  const { from, to, scrollTop } = props.positionState
  if (editor.value && from > 0) editor.value.commands.setTextSelection({ from, to })
  if (viewport.value) viewport.value.scrollTop = scrollTop
})
onBeforeUnmount(() => {
  observer?.disconnect()
  editor.value?.destroy()
})
defineExpose({
  getMarkdown() {
    if (!editor.value) throw new Error('编辑器尚未就绪')
    try { return serialize(editor.value.state.doc) }
    catch (failure) {
      emit('error', '无法转换为 Markdown')
      throw failure
    }
  },
})
</script>

<style scoped>
.rich-tools { display: flex; padding: 4px 8px; border-bottom: 1px solid var(--md-border); flex: none; }
.buttons { display: flex; overflow-x: auto; scrollbar-width: thin; }
.rich-tools .more { display: none; margin-left: auto; }
dialog { width: min(340px, 92vw); max-height: calc(var(--md-viewport-height, 100dvh) - 32px); top: calc(var(--md-viewport-top, 0px) + var(--md-viewport-height, 100dvh) / 2); bottom: auto; margin-block: 0; transform: translateY(-50%); padding: 6px; color: inherit; background: var(--md-bg); border: 1px solid var(--md-border); border-radius: 8px; }
dialog::backdrop { background: #0006; }
.tool-menu { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.rich-tools .tool-menu button { width: auto; height: auto; min-height: 44px; grid-template-columns: 22px 1fr; justify-items: start; gap: 6px; }
.rich-tools button { display: grid; place-items: center; width: 36px; height: 36px; flex: none; border: none; border-radius: 5px; background: none; color: inherit; cursor: pointer; }
.rich-tools button:is(:hover, [aria-pressed=true]) { color: var(--md-accent); background: var(--md-hover); }
.rich-document { min-height: 0; flex: 1; overflow: auto; }
.rich-document :deep(.tiptap) { margin: auto; max-width: 900px; padding: 20px clamp(16px, 4vw, 48px) 30vh; line-height: 1.65; font-size: 16px; overflow-wrap: anywhere; min-height: 100%; outline: none; }
.rich-document :deep(:is(h1,h2,h3,h4,h5,h6)) { line-height: 1.3; }
.rich-document :deep(a) { color: var(--md-accent); cursor: pointer; }
.rich-document :deep([contenteditable=true] img) { cursor: pointer; }
.rich-document :deep(blockquote) { margin-inline: 0; padding-inline-start: 1em; border-left: 3px solid var(--md-border); color: var(--md-muted); }
.rich-document :deep(:is(ul,ol)) { padding-inline-start: 1.6em; }
.rich-document :deep(ul[data-type=taskList]) { list-style: none; padding-inline-start: 0; }
.rich-document :deep(ul[data-type=taskList] > li) { display: flex; align-items: baseline; gap: .5em; }
.rich-document :deep(li p) { margin: .12em 0; }
.rich-document :deep(img) { max-width: 100%; height: auto; }
.rich-document :deep(code) { padding: .13em .3em; background: var(--md-hover); border-radius: 4px; }
.rich-document :deep(pre) { background: var(--md-hover); border-radius: 6px; padding: 12px; white-space: pre; overflow-x: auto; }
.rich-document :deep(pre code) { padding: 0; }
.rich-document :deep(.tableWrapper) { overflow: auto; }
.rich-document :deep(table) { border-collapse: collapse; }
.rich-document :deep(:is(th,td)) { min-width: 72px; padding: 6px 12px; border: 1px solid var(--md-border); }
.rich-document :deep(:is(th,.selectedCell)) { background: var(--md-hover); }
.rich-document :deep(:is(th,td) p) { margin: 0; }
.rich-document :deep(.md-preview) { max-width: 100%; overflow: auto; text-align: center; white-space: pre; }
.rich-document :deep(.inlineMath) { display: inline-block; vertical-align: middle; }
.rich-document :deep(.md-preview[role=button]) { cursor: pointer; }
.rich-document :deep(.md-preview[role=button]:hover) { outline: 1px dashed var(--md-accent); }
@media (max-width: 760px), (pointer: coarse) {
  .buttons button, .rich-tools .more { width: 44px; height: 44px; }
  .rich-tools .more { display: grid; }
  .buttons .secondary { display: none; }
}
</style>
