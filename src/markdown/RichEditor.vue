<template>
  <div v-if="editor && !readOnly" class="rich-tools" role="group" aria-label="编辑工具">
    <button v-for="tool in tools" :key="tool.label" type="button" :title="tool.label" :aria-label="tool.label"
      :aria-pressed="tool.active" @mousedown.prevent @click="tool.run">
      <component :is="tool.icon" :size="18" />
    </button>
  </div>
  <EditorContent v-if="editor" class="rich-document" :editor="editor" />
  <dialog ref="dialog" aria-labelledby="edit-title" @keydown.stop>
    <form @submit.prevent="apply">
      <strong id="edit-title">{{ labels[editing] }}</strong>
      <input v-if="editing === 'link' || editing === 'image'" v-model="caption" aria-label="显示文字" placeholder="显示文字">
      <textarea v-model="value" autofocus :aria-label="labels[editing]" :rows="editing === 'mermaid' ? 10 : 3" spellcheck="false" />
      <span v-if="error" role="alert">{{ error }}</span>
      <footer>
        <button type="button" @click="dialog?.close()">取消</button>
        <button type="submit">确定</button>
      </footer>
    </form>
  </dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Editor, EditorContent } from '@tiptap/vue-3'
import type { NodeViewRenderer } from '@tiptap/core'
import {
  Bold, Code, CodeXml, Columns3, Heading, Image, Italic, Link, List, ListChecks, ListOrdered, Minus,
  Quote, Redo2, Rows3, Sigma, SquareFunction, Strikethrough, Table, Tag, Undo2, Workflow, type LucideIcon,
} from '@lucide/vue'
import { renderMermaid } from '../components/content/mermaidRenderer'
import { openDocument, resourceUrl, richExtensions, type PreviewType } from './richDocument'

const props = defineProps<{ source: string; cwd: string; readOnly: boolean; dark: boolean }>()
const emit = defineEmits<{ dirty: []; error: [message: string] }>()
const editor = shallowRef<Editor>()
const dialog = ref<HTMLDialogElement>()
const labels = { inlineMath: '行内公式', blockMath: '独立公式', mermaid: 'Mermaid 图表', image: '图片地址', link: '链接地址', language: '代码块语言' }
const editing = ref<keyof typeof labels>('inlineMath')
const value = ref('')
const caption = ref('')
const error = ref('')
let position: number | undefined
let serialize: ReturnType<ReturnType<typeof openDocument>['serializer']>

function edit(kind: keyof typeof labels, initial = '', pos?: number) {
  if (props.readOnly || !editor.value) return
  const e = editor.value
  editing.value = kind
  position = pos
  error.value = ''
  if (kind === 'link' && e.isActive('link')) {
    e.commands.extendMarkRange('link')
    initial = e.getAttributes('link').href
  }
  const { from, to } = e.state.selection
  caption.value = e.state.doc.textBetween(from, to)
  value.value = initial
  dialog.value?.showModal()
}

function apply() {
  const e = editor.value
  if (!e || props.readOnly) return
  const kind = editing.value
  const text = value.value.trim()
  const chain = e.chain().focus()
  let ok: boolean
  if (kind === 'language') {
    if (/[\r\n`]/u.test(text)) {
      error.value = '语言标记不能包含换行或反引号'
      return
    }
    ok = chain.updateAttributes('codeBlock', { language: text || null }).run()
  } else if (kind === 'link' || kind === 'image') {
    if (!text && kind === 'link' && e.isActive('link')) {
      chain.unsetLink().run()
      dialog.value?.close()
      return
    }
    if (!resourceUrl(text, props.cwd, kind === 'image')) {
      error.value = '请填写有效网址或文件路径'
      return
    }
    const target = text.replace(/ /gu, '%20')
    ok = kind === 'link'
      ? chain.insertContent({ type: 'text', text: caption.value || text, marks: [{ type: 'link', attrs: { href: target } }] }).run()
      : chain.setImage({ src: target, alt: caption.value }).run()
  } else {
    if (!text || (kind === 'inlineMath' && text.includes('\n'))) {
      error.value = '内容不能为空，行内公式仅支持单行'
      return
    }
    const node = { type: kind, attrs: { value: text } }
    ok = position === undefined ? chain.insertContent(node).run()
      : chain.insertContentAt({ from: position, to: position + 1 }, node).run()
  }
  if (ok) dialog.value?.close()
  else error.value = '当前位置无法插入该内容'
}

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
    const instance = new Editor({
      extensions, content: document.doc, editable: !props.readOnly, enableContentCheck: true,
      onContentError({ error }) { throw error },
      onUpdate() { if (!props.readOnly) emit('dirty') },
      editorProps: {
        attributes: { 'aria-label': 'Markdown 正文' },
        handleClick(_, __, event) {
          const anchor = (event.target as Element)?.closest('a[href]')
          if (!anchor || props.readOnly || event.metaKey || event.ctrlKey) return false
          event.preventDefault()
          return false
        },
      },
    })
    serialize = document.serializer(instance.state.doc)
    editor.value = instance
  } catch (failure) {
    emit('error', failure instanceof Error ? failure.message : '预览加载失败')
  }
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
.rich-tools { display: flex; padding: 4px 8px; border-bottom: 1px solid var(--md-border); overflow-x: auto; flex: none; scrollbar-width: thin; }
.rich-tools button { display: grid; place-items: center; width: 36px; height: 36px; flex: none; border: none; border-radius: 5px; background: none; color: inherit; cursor: pointer; }
.rich-tools button:is(:hover, [aria-pressed=true]) { color: var(--md-accent); background: var(--md-hover); }
.rich-document { min-height: 0; flex: 1; overflow: auto; }
.rich-document :deep(.tiptap) { margin: auto; max-width: 900px; padding: 20px clamp(16px, 4vw, 48px) 30vh; line-height: 1.65; font-size: 16px; overflow-wrap: anywhere; min-height: 100%; outline: none; }
.rich-document :deep(:is(h1,h2,h3,h4,h5,h6)) { line-height: 1.3; }
.rich-document :deep(a) { color: var(--md-accent); }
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
dialog { color: inherit; background: var(--md-bg); border: 1px solid var(--md-border); width: min(440px, 90vw); border-radius: 8px; }
dialog::backdrop { background: #0006; }
form { display: grid; gap: 12px; }
form :is(input, textarea) { min-width: 0; resize: vertical; padding: 10px; color: inherit; background: var(--md-hover); border: 1px solid var(--md-border); border-radius: 4px; font-size: 16px; }
footer { display: flex; justify-content: end; gap: 6px; }
footer button { background: var(--md-hover); color: inherit; padding: 10px 16px; border: none; border-radius: 5px; cursor: pointer; }
footer button[type=submit] { background: var(--md-accent); color: var(--md-bg); }
@media (pointer: coarse) { .rich-tools button { width: 44px; height: 44px; } }
</style>
