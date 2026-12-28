<template>
  <article
    class="thread-user-input"
    :class="{ 'is-queued': hasQueueAbove }"
    :inert="sending"
    :aria-busy="sending"
    @pointerdown.capture="touched = true"
    @click.capture="touched = true"
    @input.capture="touched = true"
    @keydown="onKeydown"
  >
    <template v-if="current">
      <div
        :key="current.id"
        class="question-body"
        @touchstart.passive="onTouchStart"
        @touchend="onTouchEnd"
      >
        <header ref="heading" tabindex="-1" class="question-heading">
          <button v-if="dismissible" type="button" class="question-close" :aria-label="t('Close')" @click="emit('dismiss')">
            <IconTablerX />
          </button>
          <button v-else-if="canSkip" type="button" class="float-right ml-2 px-1 font-normal" @click="skip">
            {{ remaining <= 60 && !touched ? t('Skip in {seconds}s', { seconds: remaining }) : t('Skip') }}
          </button>
          <span v-if="current.question && current.header && current.header !== current.question" class="question-topic">
            {{ current.header }}
          </span>
          {{ current.question || current.header || t('Your answer') }}
          <span v-if="requestCount && requestCount > 1" class="question-muted">
            {{ t('{count} pending', { count: requestCount }) }}
          </span>
        </header>

        <button
          v-for="(option, position) in current.options"
          :key="option.label"
          type="button"
          class="question-option"
          :aria-pressed="current.selected === option.label"
          @click="choose(option.label)"
        >
          <span class="question-number" aria-hidden="true">
            <svg v-if="current.selected === option.label" viewBox="0 0 16 16" fill="none">
              <path d="m3 8 3 3 7-7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <template v-else>{{ position + 1 }}</template>
          </span>
          <span class="min-w-0">
            <span class="font-medium">{{ option.label }}</span>
            <span v-if="option.description" class="question-muted">{{ option.description }}</span>
          </span>
        </button>
      </div>

      <p v-if="failed" role="alert" class="px-2 py-1 text-xs">{{ t('Could not send answers. Try again.') }}</p>
      <footer class="question-footer">
        <div v-if="count > 1" class="question-nav">
          <button type="button" :aria-label="t('Previous question')" :disabled="index === 0" @click="goTo(index - 1)">
            <IconTablerChevronLeft />
          </button>
          <span aria-live="polite">{{ index + 1 }} / {{ count }}</span>
          <button type="button" :aria-label="t('Next question')" :disabled="index === count - 1" @click="goTo(index + 1)">
            <IconTablerChevronRight />
          </button>
        </div>
        <input
          v-if="current.isOther || !current.options.length"
          :key="current.id"
          v-model="text"
          class="question-input"
          :type="current.isSecret ? 'password' : 'text'"
          :placeholder="t(current.options.length ? 'Other answer' : 'Your answer')"
          :aria-label="t(current.options.length ? 'Other answer' : 'Your answer')"
          autocomplete="off"
          @keydown.enter="onEnter"
        />
        <button type="button" class="question-submit" :disabled="!answered || sending" @click="continueOrSend">
          {{ t(sending ? 'Sending...' : complete || count === 1 ? 'Send' : 'Next') }}
        </button>
      </footer>
    </template>
    <div v-else class="question-footer">
      {{ t('No questions to answer') }}
      <button type="button" class="question-submit" @click="skip">
        {{ t('Skip') }}
      </button>
    </div>
  </article>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UserInputResult } from '../../types/codex'
import IconTablerChevronLeft from '../icons/IconTablerChevronLeft.vue'
import IconTablerChevronRight from '../icons/IconTablerChevronRight.vue'
import IconTablerX from '../icons/IconTablerX.vue'
import { useThreadUserInput } from './threadUserInput'

const props = defineProps<{
  request: object
  requestCount?: number
  hasQueueAbove?: boolean
  dismissible?: boolean
  sending?: boolean
  failed?: boolean
}>()
const emit = defineEmits<{ submit: [result: UserInputResult]; dismiss: [] }>()
const { t } = useUiLanguage()
const { count, index, current, answered, complete, text, goTo, choose, advance, result, canSkip, touched } =
  useThreadUserInput(props.request)
const heading = ref<HTMLElement | null>(null)
let touchStart: Touch | null = null

const remaining = ref(120)
let timer: number | undefined
onMounted(() => {
  if (!canSkip || touched.value || props.failed || props.sending) return
  timer = window.setInterval(() => {
    if (touched.value || props.sending || props.failed) return window.clearInterval(timer)
    if (heading.value?.ownerDocument.hidden) return
    if (--remaining.value === 0) skip()
  }, 1000)
})
onUnmounted(() => window.clearInterval(timer))

function skip(): void {
  touched.value = true
  window.clearInterval(timer)
  emit('submit', { answers: {} })
}

watch(index, () => heading.value?.focus({ preventScroll: true }), { flush: 'post' })

function continueOrSend(): void {
  const response = result()
  if (response) emit('submit', response)
  else advance()
}

function onEnter(event: KeyboardEvent): void {
  if (event.isComposing || event.repeat) return
  event.preventDefault()
  continueOrSend()
}

function onKeydown(event: KeyboardEvent): void {
  touched.value = true
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
  if ((event.target as HTMLElement)?.tagName === 'INPUT') return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  goTo(index.value + (event.key === 'ArrowRight' ? 1 : -1))
}

function onTouchStart(event: TouchEvent): void {
  touchStart = event.touches.length === 1 ? event.touches[0] : null
}

function onTouchEnd(event: TouchEvent): void {
  const start = touchStart
  touchStart = null
  const end = event.changedTouches[0]
  if (!start || !end || count < 2) return
  const dx = end.clientX - start.clientX
  const dy = end.clientY - start.clientY
  if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) return
  if (event.cancelable) event.preventDefault()
  goTo(index.value + (dx < 0 ? 1 : -1))
}
</script>

<style scoped>
@reference "tailwindcss";

.thread-user-input {
  @apply mx-auto flex w-full max-w-[min(var(--chat-column-max,72rem),100%)] min-w-0 flex-col rounded-2xl border border-zinc-300 bg-white p-2 text-sm text-zinc-900 shadow-sm;
  --question-muted: var(--color-zinc-600);
  --question-line: var(--color-zinc-200);
  --question-hover: var(--color-zinc-100);
  --question-inverse: white;
  --question-strong: var(--color-zinc-900);
  max-height: min(22rem, 46dvh, calc(var(--visual-viewport-height, 100dvh) * .6));
  overflow-wrap: anywhere;
}

.thread-user-input.is-queued {
  @apply rounded-t-none border-t-0;
}

.question-body {
  @apply min-h-0 overflow-y-auto overscroll-contain;
}

.question-heading {
  @apply px-2 pb-1.5 pt-1 text-[15px] leading-6 font-semibold whitespace-pre-wrap outline-none;
}

.question-close {
  @apply float-right -mt-1 -mr-1 ml-2 grid size-8 place-items-center rounded-full;
  color: var(--question-muted);
}

.question-close svg {
  @apply size-4;
}

.question-topic {
  @apply mr-1.5 inline-block rounded-md px-1.5 align-middle text-xs leading-5 font-medium;
  background: var(--question-hover);
  color: var(--question-muted);
}

.question-option {
  @apply flex w-full items-start gap-2.5 rounded-lg px-2 py-2.5 text-left leading-5 transition-colors focus-visible:outline-offset-[-2px];
}

@media (hover: hover) {
  .question-option:hover,
  .question-close:hover,
  .question-nav button:hover:not(:disabled) {
    background: var(--question-hover);
  }
}

.question-option[aria-pressed="true"] {
  background: var(--question-hover);
}

.question-number {
  @apply inline-flex size-5 shrink-0 items-center justify-center rounded-md border text-xs tabular-nums;
  border-color: var(--question-line);
  color: var(--question-muted);
}

.question-number svg {
  @apply size-3.5;
}

.question-muted {
  @apply ml-1.5 text-[13px] font-normal;
  color: var(--question-muted);
}

.question-footer {
  @apply flex shrink-0 items-center gap-2;
}

.question-body ~ .question-footer {
  @apply mt-1.5 border-t pt-2;
  border-color: var(--question-line);
}

.question-nav {
  @apply flex shrink-0 items-center text-xs tabular-nums;
  color: var(--question-muted);
}

.question-nav button {
  @apply grid size-9 place-items-center rounded-full disabled:opacity-30;
}

.question-nav svg {
  @apply size-4;
}

.question-input {
  @apply h-9 min-w-0 flex-1 rounded-lg border px-2.5 text-base outline-none sm:text-sm;
  border-color: var(--question-line);
}

.question-input:focus {
  border-color: var(--question-muted);
}

.question-submit {
  @apply ml-auto h-9 shrink-0 rounded-full px-4 text-sm font-medium hover:opacity-85 disabled:opacity-35;
}

.question-option[aria-pressed="true"] .question-number,
.question-submit {
  background: var(--question-strong);
  border-color: var(--question-strong);
  color: var(--question-inverse);
}
</style>
