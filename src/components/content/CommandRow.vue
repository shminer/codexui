<template>
  <div v-if="command" class="cmd-activity">
    <div class="cmd-heading">
      <button type="button" class="cmd-toggle" :aria-expanded="expanded" :title="expanded ? t('Collapse') : t('View output')" @click="emit('toggle')">
        <component v-if="command.integration || running || expanded" :is="command.integration ? Command : SquareTerminal" :size="16" :stroke-width="1.6" aria-hidden="true" />
        <span class="truncate" :class="{ 'cmd-running': running }">{{ expanded ? t('Hide {name}', { name }) : label }}</span>
        <span v-if="duration && !expanded" class="shrink-0">{{ duration }}</span>
        <span v-if="error" class="cmd-error">{{ error }}</span>
        <ChevronRight class="cmd-arrow" :size="16" :stroke-width="1.6" aria-hidden="true" />
      </button>
      <button v-if="expanded" type="button" class="cmd-enlarge" :title="t('Expand details')" :aria-label="t('Expand details')" @click="openDialog">
        <Maximize2 :size="14" aria-hidden="true" />
      </button>
    </div>
    <Transition name="cmd-reveal">
      <div v-if="expanded" class="cmd-reveal">
        <div class="min-h-0 overflow-hidden">
          <dialog ref="dialog" class="cmd-dialog" :aria-label="name" @close="enlarged = false" @click.self="dialog?.close()">
            <header class="flex items-center justify-between gap-2 px-4 py-2">
              <span class="truncate">{{ name }}</span>
              <button type="button" class="grid size-9 place-items-center" autofocus :title="t('Close')" :aria-label="t('Close')" @click="dialog?.close()"><X :size="18" /></button>
            </header>
          </dialog>
          <Teleport v-if="dialog" :to="dialog" :disabled="!enlarged">
            <div class="cmd-children">
              <button v-if="command.readFile && !enlarged" type="button" class="cmd-file" :aria-expanded="fileOpen" :title="command.command" @click="fileOpen = !fileOpen">
                <ChevronRight class="cmd-arrow" :size="13" aria-hidden="true" />
                <span class="shrink-0">View file ·</span>
                <span class="truncate font-medium text-[var(--cmd-ink)]">{{ command.readFile }}</span>
              </button>
              <Transition name="cmd-reveal">
                <div v-if="!command.readFile || fileOpen || enlarged" class="cmd-reveal">
                  <div class="cmd-body">
                    <div class="cmd-source">
                      <CopyableOutputBlock :copy-text="command.command" :label="command.readFile ? t('Copy path') : t('Copy original command')">
                        <code class="cmd-label">{{ showOriginal ? command.command : display.text }}</code>
                      </CopyableOutputBlock>
                      <button v-if="display.shell" type="button" class="min-h-8" :aria-pressed="showOriginal" @click="showOriginal = !showOriginal">
                        {{ showOriginal ? t('Hide shell prefix') : t('Original command') }}
                      </button>
                    </div>
                    <CommandOutput :thread-id="threadId" :message="message" :condensed="condensed && !enlarged" :recoverable-history="recoverableHistory && !command.integration" :history-source="historySource" />
                  </div>
                </div>
              </Transition>
            </div>
          </Teleport>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight, Command, Maximize2, SquareTerminal, X } from '@lucide/vue'
import { t } from '../../composables/useUiLanguage'
import type { ThreadHistorySource, UiMessage } from '../../types/codex'
import CommandOutput from './CommandOutput.vue'
import CopyableOutputBlock from './CopyableOutputBlock.vue'

const props = defineProps<{
  message: UiMessage
  threadId: string
  expanded: boolean
  condensed: boolean
  recoverableHistory: boolean
  historySource?: ThreadHistorySource
}>()
const emit = defineEmits<{ toggle: [] }>()
const showOriginal = ref(false)
const command = computed(() => props.message.commandExecution)
const running = computed(() => command.value?.status === 'inProgress')
const dialog = ref<HTMLDialogElement>()
const enlarged = ref(false)
const fileOpen = ref(false)
const name = computed(() => command.value?.readFile ? 'Read File or URL' : t('Command'))
const error = computed(() => {
  const ce = command.value
  switch (ce?.status) {
    case 'completed': return ce.exitCode ? t('Exit {code}', { code: ce.exitCode }) : ''
    case 'failed': return t('Failed')
    case 'declined': return t('Declined')
    case 'interrupted': return t('Stopped')
    default: return ''
  }
})
const duration = computed(() => {
  const ms = command.value?.durationMs
  return !running.value && ms && ms >= 1000 ? t('for {seconds}s', { seconds: Math.round(ms / 1000) }) : ''
})
const label = computed(() => {
  const ce = command.value
  if (running.value) return ce?.readFile
    ? t('Reading {file}', { file: ce.readFile })
    : t('Running {command}', { command: display.value.text })
  if (error.value) return ce?.readFile || display.value.text
  if (ce?.integration) return t('Ran a command with the {name} integration', { name: ce.integration })
  return t('Ran {command}', { command: display.value.text })
})

function openDialog() {
  dialog.value?.showModal()
  enlarged.value = true
}

const display = computed(() => {
  const raw = command.value?.command || '(command)'
  // Only unwrap a recognized shell at the start. Keep the source intact for copying.
  const prefix = raw.match(/^"?(?:[a-z]:[\\/][^"\r\n]*?[\\/])?(?:powershell|pwsh)(?:\.exe)?"?(?:\s+-(?:NoProfile|NoLogo|NonInteractive))*\s+-(?:Command|c)\s+/i)
    ?? raw.match(/^(?:\/[\w./-]*\/)?(bash|zsh|sh)\s+-l?c\s+/)
  if (!prefix) return { shell: '', text: raw }
  const body = raw.slice(prefix[0].length)
  return { shell: prefix[1] || 'PowerShell', text: body.replace(/^(["'])(.*)\1$/s, '$2') || raw }
})
</script>

<style scoped>
.cmd-heading, .cmd-toggle { display: flex; align-items: center; min-width: 0; }
.cmd-heading { position: relative; width: fit-content; max-width: 100%; color: var(--cmd-muted); font-size: 16px; line-height: 24px; }
.cmd-toggle { gap: 10px; min-height: 36px; text-align: left; transition: color 150ms; }
.cmd-toggle svg, .cmd-error { flex-shrink: 0; }
.cmd-error { font-size: 13px; color: var(--cmd-error); }
.cmd-heading button:hover, .cmd-heading button:focus-visible { color: var(--cmd-ink); }
.cmd-arrow { transition: transform 160ms, opacity 150ms; }
.cmd-toggle[aria-expanded="true"] .cmd-arrow { margin-left: 26px; transform: rotate(90deg); }
.cmd-enlarge { position: absolute; right: 20px; display: grid; place-items: center; width: 28px; height: 34px; }
.cmd-file { display: flex; align-items: center; gap: 6px; max-width: 100%; min-height: 36px; color: var(--cmd-muted); font-size: 14px; }
.cmd-file[aria-expanded="true"] .cmd-arrow { transform: rotate(90deg); }
.cmd-body { min-height: 0; overflow: hidden; border-radius: 8px; background: var(--cmd-panel); color: var(--cmd-ink); }
.cmd-source { padding: 8px 12px 0; font-size: 12px; }
.cmd-label { display: block; min-height: 32px; padding: 6px 76px 6px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.cmd-children { padding: 8px 0 0 12px; }
.cmd-dialog { margin: auto; padding: 0; width: min(920px, 94vw); max-height: 88dvh; border-radius: 8px; background: var(--cmd-surface); color: var(--cmd-ink); }
.cmd-dialog::backdrop { background: rgb(0 0 0 / 38%); }
.cmd-dialog .cmd-children { padding: 0 16px 16px; }
.cmd-reveal { display: grid; grid-template-rows: 1fr; }
@media (hover: hover) {
  .cmd-heading:not(:hover):not(:focus-within) [aria-expanded="false"] .cmd-arrow { opacity: 0; }
}
@media (prefers-reduced-motion: no-preference) {
  .cmd-reveal-enter-active, .cmd-reveal-leave-active { transition: grid-template-rows 180ms ease-out, opacity 150ms; }
  .cmd-reveal-enter-from, .cmd-reveal-leave-to { grid-template-rows: 0fr; opacity: 0; }
  .cmd-running {
    background: linear-gradient(100deg, currentColor 36%, color-mix(in srgb, currentColor 30%, transparent) 50%, currentColor 64%) 100% 0 / 250% 100%;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    animation: cmd-sheen 1.8s linear infinite;
  }
}
@media (prefers-reduced-motion: reduce) { .cmd-arrow, .cmd-toggle { transition: none; } }
@keyframes cmd-sheen { to { background-position: 0 0; } }
</style>
