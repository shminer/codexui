<template>
  <dialog ref="dialog" aria-labelledby="edit-title" @keydown.stop @close="value = ''" @click.self="dialog?.close()">
    <section v-if="linkMenu" class="links">
      <strong id="edit-title">{{ caption || value }}</strong>
      <a v-if="target" :href="target" target="_blank" rel="noopener noreferrer" @click="dialog?.close()"><ExternalLink />打开链接</a>
      <button type="button" @click="linkMenu = false"><Pencil />编辑链接</button>
      <button type="button" @click="remove"><Unlink />取消链接</button>
      <button type="button" @click="dialog?.close()"><X />关闭</button>
    </section>
    <form v-else @submit.prevent="apply">
      <strong id="edit-title">{{ labels[kind] }}</strong>
      <input v-if="kind === 'link' || kind === 'image'" v-model="caption" :aria-label="captionLabel" :placeholder="captionLabel">
      <textarea v-model="value" autofocus :aria-label="labels[kind]" :rows="kind === 'mermaid' ? 8 : 3" spellcheck="false" />
      <div v-if="math" ref="sample" class="sample" aria-label="公式预览" />
      <span v-if="error || previewError" role="alert">{{ error || previewError }}</span>
      <footer>
        <button v-if="kind === 'image' && existing" type="button" class="remove" @click="remove"><Trash2 />删除图片</button>
        <button type="button" @click="dialog?.close()">取消</button>
        <button type="submit">确定</button>
      </footer>
    </form>
  </dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Editor } from '@tiptap/vue-3'
import { ExternalLink, Pencil, Trash2, Unlink, X } from '@lucide/vue'
import { resourceUrl } from './resources'

const props = defineProps<{ editor: Editor; cwd: string }>()
const labels = { inlineMath: '行内公式', blockMath: '独立公式', mermaid: 'Mermaid 图表', image: '图片地址', link: '链接地址', language: '代码块语言' }
const dialog = ref<HTMLDialogElement>()
const sample = ref<HTMLElement>()
const kind = ref<keyof typeof labels>('inlineMath')
const value = ref('')
const caption = ref('')
const error = ref('')
const previewError = ref('')
const linkMenu = ref(false)
const existing = ref(false)
const target = computed(() => resourceUrl(value.value, props.cwd))
const captionLabel = computed(() => kind.value === 'image' ? '图片替代文字' : '显示文字')
const math = computed(() => kind.value === 'inlineMath' || kind.value === 'blockMath')
let position: number | undefined
let originalCaption = ''

async function open(type: keyof typeof labels, initial = '', pos?: number) {
  const e = props.editor
  if (!e.isEditable) return
  kind.value = type
  position = pos
  error.value = previewError.value = ''
  linkMenu.value = type === 'link' && e.isActive('link')
  if (linkMenu.value) {
    e.commands.extendMarkRange('link')
    initial = e.getAttributes('link').href
  }
  existing.value = type === 'image' && e.isActive('image')
  const { from, to } = e.state.selection
  const image = e.getAttributes('image')
  originalCaption = existing.value ? image.alt || '' : e.state.doc.textBetween(from, to)
  caption.value = originalCaption
  value.value = existing.value ? image.src : initial
  await nextTick()
  dialog.value?.showModal()
}
defineExpose({ open })

watch([value, kind, sample], ([text, type, container], _, cleanup) => {
  error.value = previewError.value = ''
  if (!math.value || !container) return
  container.replaceChildren()
  if (!text.trim()) return
  let active = true
  const timer = window.setTimeout(async () => {
    try {
      const [{ default: katex }] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')])
      if (active) katex.render(text, container, { displayMode: type === 'blockMath', trust: false, maxSize: 20 })
    } catch {
      if (active) previewError.value = '公式预览失败，请检查 LaTeX 语法。'
    }
  }, 100)
  cleanup(() => { active = false; window.clearTimeout(timer) })
}, { flush: 'post' })

function remove() {
  const chain = props.editor.chain().focus()
  if (kind.value === 'image') chain.deleteSelection().run()
  else chain.unsetLink().run()
  dialog.value?.close()
}

function apply() {
  const e = props.editor
  if (!e.isEditable) return
  const text = value.value.trim()
  const chain = e.chain().focus()
  let ok: boolean
  if (kind.value === 'language') {
    if (/[\r\n`]/u.test(text)) {
      error.value = '语言标记不能包含换行或反引号'
      return
    }
    ok = chain.updateAttributes('codeBlock', { language: text || null }).run()
  } else if (kind.value === 'link' || kind.value === 'image') {
    if (!resourceUrl(text, props.cwd, kind.value === 'image')) {
      error.value = '请填写有效网址或文件路径'
      return
    }
    const path = text.replace(/ /gu, '%20')
    if (kind.value === 'image') {
      const attrs = { src: path, alt: caption.value }
      ok = existing.value ? chain.updateAttributes('image', attrs).run() : chain.setImage(attrs).run()
    } else {
      const attrs = { ...e.getAttributes('link'), href: path }
      ok = caption.value === originalCaption && !e.state.selection.empty
        ? chain.setMark('link', attrs).run()
        : chain.insertContent({ type: 'text', text: caption.value || text, marks: [{ type: 'link', attrs }] }).run()
    }
  } else {
    if (!text || (kind.value === 'inlineMath' && text.includes('\n'))) {
      error.value = '内容不能为空，行内公式仅支持单行'
      return
    }
    const node = { type: kind.value, attrs: { value: text } }
    ok = position === undefined ? chain.insertContent(node).run()
      : chain.insertContentAt({ from: position, to: position + 1 }, node).run()
  }
  if (ok) dialog.value?.close()
  else error.value = '当前位置无法插入该内容'
}
</script>

<style scoped>
dialog { position: fixed; margin: 0; inset: var(--md-viewport-top, 0px) 0 auto; border: none; max-width: none; max-height: none; padding: 0; color: inherit; background: transparent; width: 100%; height: var(--md-viewport-height, 100dvh); }
dialog[open] { display: grid; place-items: center; }
dialog::backdrop { background: #0006; }
form, section { box-sizing: border-box; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 16px; width: min(440px, 94%); max-height: 94%; overflow: auto; background: var(--md-bg); border: 1px solid var(--md-border); border-radius: 8px; }
strong { overflow-wrap: anywhere; }
input, textarea { min-width: 0; resize: vertical; padding: 10px; color: inherit; background: var(--md-hover); border: 1px solid var(--md-border); border-radius: 4px; font-size: 16px; }
textarea { max-height: 24dvh; }
.sample { overflow: auto; max-height: 22dvh; text-align: center; }
[role=alert], .remove { color: var(--md-warning); }
footer { display: flex; justify-content: end; flex-wrap: wrap; gap: 6px; }
button, a { display: flex; align-items: center; gap: 8px; font: inherit; background: var(--md-hover); color: inherit; padding: 0 12px; min-height: 44px; border: none; border-radius: 5px; cursor: pointer; text-decoration: none; }
.links { gap: 6px; width: min(320px, 94%); }
svg { width: 18px; height: 18px; }
.remove { margin-right: auto; }
button[type=submit] { background: var(--md-accent); color: var(--md-bg); }
</style>
