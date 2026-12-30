<template>
  <template v-for="(block, index) in blocks" :key="index">
    <MessageMath
      v-if="block.type === 'displayMath' || block.type === 'inlineMath'"
      :source="block.raw"
      :latex="block.latex"
      :display="block.type === 'displayMath'"
      :owner-document="ownerDocument"
    />
    <MessageMath
      v-else-if="block.type === 'code' && codeFormula(block)"
      :source="block.raw"
      :latex="block.text"
      :display="true"
      :owner-document="ownerDocument"
    />
    <MermaidBlock
      v-else-if="block.type === 'code' && isMermaidLanguage(block.lang ?? '')"
      :source="block.text"
      :streaming="streaming"
      :owner-document="ownerDocument"
    />
    <div v-else-if="block.type === 'code'" class="message-code-block">
      <CopyableOutputBlock :copy-text="block.text" label="Copy code block">
        <div v-if="block.lang" class="message-code-language">{{ block.lang }}</div>
        <pre class="message-code-pre"><code class="hljs" v-html="renderHighlightedCodeHtml(block.lang ?? '', block.text)"></code></pre>
      </CopyableOutputBlock>
    </div>
    <component
      :is="block.ordered ? 'ol' : 'ul'"
      v-else-if="block.type === 'list'"
      class="message-list"
      :class="block.ordered ? 'message-list-ordered' : 'message-list-unordered'"
      :start="block.ordered ? block.start : undefined"
    >
      <li v-for="(item, itemIndex) in block.items" :key="itemIndex" class="message-list-item" :class="{ 'message-task-item': item.task }">
        <span v-if="item.task" class="message-task-checkbox" :data-checked="item.checked">{{ item.checked ? '☑' : '☐' }}</span>
        <div class="message-list-item-content">
          <MessageBlockRenderer v-bind="props" :blocks="item.tokens" />
        </div>
      </li>
    </component>
    <div v-else-if="block.type === 'table'" class="message-table-wrap">
      <table class="message-table">
        <thead><tr>
          <th v-for="(cell, i) in block.header" :key="i" class="message-table-head-cell" :style="{ textAlign: cell.align || undefined }">
            <MessageBlockRenderer v-bind="props" :blocks="cell.tokens" />
          </th>
        </tr></thead>
        <tbody>
          <tr v-for="(row, j) in block.rows" :key="j" class="message-table-body-row">
            <td v-for="(cell, i) in row" :key="i" class="message-table-cell" :style="{ textAlign: cell.align || undefined }">
              <MessageBlockRenderer v-bind="props" :blocks="cell.tokens" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <hr v-else-if="block.type === 'hr'" class="message-divider">
    <br v-else-if="block.type === 'br'">
    <template v-else-if="block.type === 'image'">
      <button v-if="!failedImages?.has(block.href) && imageSource(block.href, cwd)" class="message-image-button" type="button" @click.stop="openImage(imageSource(block.href, cwd))">
        <img class="message-image-preview message-markdown-image" :src="imageSource(block.href, cwd)" :alt="block.text || 'Embedded message image'" loading="lazy" @error="onImageFailure(block.href)">
      </button>
      <span v-else>{{ block.raw }}</span>
    </template>
    <template v-else-if="block.type === 'link' || block.type === 'chatReference' || block.type === 'codespan'">
      <template v-for="link in [!inLink && linkFor(block)]" :key="index">
        <a v-if="link" class="message-file-link" :href="link.href" target="_blank" rel="noopener noreferrer" :title="link.title">
          <MessageBlockRenderer v-if="block.type === 'link' && block.tokens" v-bind="props" :blocks="block.tokens" in-link />
          <template v-else>{{ link.label }}</template>
        </a>
        <code v-else-if="block.type === 'codespan'" class="message-inline-code">{{ block.text }}</code>
        <span v-else>{{ block.raw }}</span>
      </template>
    </template>
    <component v-else-if="block.type === 'heading' && block.tokens" :is="'h' + block.depth" class="message-heading" :class="'message-heading-h' + block.depth">
      <MessageBlockRenderer v-bind="props" :blocks="block.tokens" />
    </component>
    <component v-else-if="block.type in containers && 'tokens' in block && block.tokens" :is="containers[block.type].tag" :class="containers[block.type].style">
      <MessageBlockRenderer v-bind="props" :blocks="block.tokens" />
    </component>
    <span v-else-if="block.type === 'text' || block.type === 'escape'">{{ block.text }}</span>
    <span v-else-if="block.type === 'literal' || block.type === 'html'" class="message-text">{{ block.raw }}</span>
  </template>
</template>

<script lang="ts">
const containers: Record<string, { tag: string; style: string }> = {
  paragraph: { tag: 'p', style: 'message-text' },
  blockquote: { tag: 'blockquote', style: 'message-blockquote' },
  text: { tag: 'div', style: 'message-list-item-text message-list-item-paragraph' },
  strong: { tag: 'strong', style: 'message-bold-text' },
  em: { tag: 'em', style: 'message-italic-text' },
  del: { tag: 's', style: 'message-strikethrough-text' },
}
</script>

<script setup lang="ts">
import { ref } from 'vue'
import type { Token } from 'marked'
import { parseMarkdownLinkToken } from '../../fileReferences'
import CopyableOutputBlock from './CopyableOutputBlock.vue'
import MermaidBlock from './MermaidBlock.vue'
import MessageMath from './MessageMath.vue'
import { isMermaidLanguage } from './mermaidViewport'
import { codeFormula, imageSource, resolveChatLink } from './messageMarkdown'

const props = defineProps<{
  blocks: Token[]
  cwd: string
  streaming?: boolean
  inLink?: boolean
  ownerDocument?: Document
  openImage: (url: string) => void
  renderHighlightedCodeHtml: (language: string, value: string) => string
}>()

const failedImages = ref<Set<string>>()
function onImageFailure(href: string) {
  if (!failedImages.value) failedImages.value = new Set()
  failedImages.value.add(href)
}

function linkFor(block: Token) {
  if (block.type === 'link') return resolveChatLink(block.href, props.cwd)
  if (block.type !== 'codespan' && block.type !== 'chatReference') return
  const nested = parseMarkdownLinkToken(block.text)
  const link = resolveChatLink(nested?.target ?? block.text, props.cwd, !!nested)
  return nested && link ? { ...link, label: nested.label } : link
}
</script>

<style scoped>
@reference "tailwindcss";
.message-image-button {
  @apply inline-block max-w-full rounded-xl overflow-hidden border border-slate-300 bg-white p-0 transition hover:border-slate-400;
}

.message-image-preview {
  @apply block w-16 h-16 object-cover;
}

.message-text {
  @apply m-0 text-sm leading-relaxed whitespace-pre-wrap break-words text-slate-800;
  overflow-wrap: anywhere;
}

.message-heading {
  @apply m-0 text-slate-900 tracking-tight;
}

.message-heading-h1 {
  @apply text-2xl font-semibold leading-tight;
}

.message-heading-h2 {
  @apply text-xl font-semibold leading-tight;
}

.message-heading-h3 {
  @apply text-lg font-semibold leading-snug;
}

.message-heading-h4 {
  @apply text-base font-semibold leading-snug;
}

.message-heading-h5 {
  @apply text-sm font-semibold leading-snug uppercase tracking-[0.02em];
}

.message-heading-h6 {
  @apply text-xs font-semibold leading-snug uppercase tracking-[0.04em] text-slate-600;
}

.message-blockquote {
  @apply m-0 border-l-4 border-slate-300 pl-4 py-1 text-sm leading-relaxed whitespace-pre-wrap break-words text-slate-700 bg-slate-50/70 rounded-r-lg;
  overflow-wrap: anywhere;
}

.message-list {
  @apply m-0 pl-5 text-sm leading-relaxed text-slate-800 flex flex-col gap-1.5;
}

.message-list-unordered {
  @apply list-disc;
}

.message-list-ordered {
  @apply list-decimal;
}

.message-list-item {
  @apply pl-1;
}

.message-list-item-content {
  @apply flex flex-col gap-1.5;
}

.message-list-item-text {
  @apply whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.message-list-item-paragraph + .message-list-item-paragraph {
  @apply mt-2;
}

.message-task-list {
  @apply list-none pl-0;
}

.message-task-item {
  @apply flex items-start gap-2;
}

.message-task-checkbox {
  @apply mt-0.5 text-sm leading-none text-slate-500 select-none;
}

.message-bold-text {
  @apply font-semibold text-slate-900;
}

.message-italic-text {
  @apply italic;
}

.message-strikethrough-text {
  @apply line-through text-slate-500;
}

.message-markdown-image {
  @apply w-auto h-auto max-h-[min(460px,62vh)] object-contain bg-white;
  max-width: min(100%, 560px, 85vw);
}

.message-inline-code {
  @apply bg-transparent p-0 font-sans text-[1em] font-semibold text-inherit;
  line-height: inherit;
}

.message-code-block {
  @apply overflow-hidden rounded-xl border border-slate-200 bg-slate-950 text-slate-100;
}

.message-code-language {
  @apply border-b border-slate-800 px-3 py-2 text-[11px] font-mono uppercase tracking-[0.08em] text-slate-400;
}

.message-code-pre {
  @apply m-0 overflow-x-auto px-3 py-3 text-[13px] leading-relaxed font-mono whitespace-pre;
}

.message-code-pre :deep(.hljs) {
  @apply block bg-transparent p-0 text-inherit;
}

.message-file-link {
  @apply text-sm leading-relaxed text-[#0969da] no-underline hover:text-[#1f6feb] hover:underline underline-offset-2;
}

.message-divider {
  @apply m-0 border-0 h-px bg-slate-300/80;
}

.message-list-item-content,
.message-table-wrap {
  min-width: 0;
}

</style>
