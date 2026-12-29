<template>
  <div v-if="command" class="w-full min-w-0" :class="running ? 'cmd-status-running' : succeeded ? 'cmd-status-ok' : 'cmd-status-error'">
    <button v-if="!running && !expanded" type="button" class="cmd-row flex items-center gap-2" aria-expanded="false" @click="emit('toggle')">
      <span class="cmd-chevron text-[9px] text-zinc-400" aria-hidden="true">▶</span>
      <code class="cmd-label line-clamp-2 min-w-0 flex-1">{{ display.text }}</code>
      <span class="cmd-status">{{ status }}</span>
    </button>
    <div v-else class="cmd-row" :class="{ 'rounded-b-none': expanded }">
      <CopyableOutputBlock :copy-text="command.command" :label="t('Copy original command')">
        <div class="flex min-h-8 items-center gap-3 pr-20">
          <span class="cmd-status">{{ status }}</span>
          <span>{{ display.shell }}</span>
        </div>
        <code class="cmd-label my-1 block">{{ showOriginal ? command.command : display.text }}</code>
      </CopyableOutputBlock>
      <div class="flex items-center justify-between gap-2">
        <button type="button" class="min-h-8" :aria-expanded="expanded" @click="emit('toggle')">
          <span class="cmd-chevron text-[9px] text-zinc-400" aria-hidden="true">{{ expanded ? '▼' : '▶' }}</span>
          {{ expanded ? t('Collapse') : t('View output') }}
        </button>
        <button v-if="display.shell" type="button" class="min-h-8" :aria-pressed="showOriginal" @click="showOriginal = !showOriginal">
          {{ showOriginal ? t('Hide shell prefix') : t('Original command') }}
        </button>
      </div>
    </div>
    <div v-if="expanded" class="cmd-output-wrap cmd-output-visible overflow-hidden rounded-b-lg border border-t-0 border-zinc-200">
      <CommandOutput :thread-id="threadId" :message="message" :condensed="condensed" :recoverable-history="recoverableHistory" :history-source="historySource" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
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
const succeeded = computed(() => command.value?.status === 'completed' && command.value.exitCode === 0)
const status = computed(() => {
  const ce = command.value
  switch (ce?.status) {
    case 'inProgress': return t('Running')
    case 'completed': return succeeded.value ? '✓' : `Exit ${ce.exitCode ?? '?'}`
    case 'failed': return t('Failed')
    case 'declined': return t('Declined')
    case 'interrupted': return t('Stopped')
    default: return ''
  }
})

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
@reference "tailwindcss";

.cmd-row {
  @apply w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1 text-left text-xs text-zinc-600;
}
button.cmd-row {
  @apply min-h-9 cursor-pointer hover:bg-zinc-100;
}
.cmd-row.rounded-b-none {
  @apply rounded-b-none;
}
.cmd-label {
  @apply whitespace-pre-wrap font-mono leading-5 text-zinc-700;
  overflow-wrap: anywhere;
}
.cmd-status {
  @apply shrink-0 font-medium text-rose-600;
}
.cmd-status-running .cmd-status { @apply text-amber-600; }
.cmd-status-ok .cmd-status { @apply text-emerald-600; }
</style>
