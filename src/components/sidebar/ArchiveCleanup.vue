<template>
  <button type="button" class="thread-feature-action" :aria-expanded="open" :disabled="busy" @click="open = !open; reset()">{{ t('Clean up by date') }}</button>
  <section v-if="open" class="thread-library-confirmation">
    <fieldset :disabled="busy" class="flex flex-wrap gap-2">
      <legend>{{ t('Last active before (local date)') }}</legend>
      <button v-for="days in [7, 30, 90]" :key="days" class="thread-feature-action" type="button" @click="date = before(days); reset()">{{ t('{days} days ago', { days }) }}</button>
      <input v-model="date" class="w-full rounded border border-zinc-400 bg-transparent p-1" type="date" :max="before(0)" :aria-label="t('Last active before (local date)')" @input="reset" />
      <button type="button" class="thread-feature-action" :disabled="!date || date > before(0)" @click="scan(false)">{{ t('Preview cleanup') }}</button>
    </fieldset>
    <p role="status">{{ status }}</p>
    <div v-if="candidates.size && !busy" class="thread-library-confirmation-actions">
      <button type="button" class="thread-feature-action" @click="reset">{{ t('Cancel') }}</button>
      <button type="button" class="thread-library-confirm-delete" @click="scan(true)">{{ t('Permanently delete {count}', { count: candidates.size }) }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue'
import { t } from '../../composables/useUiLanguage'
import { archivedBefore, type ArchivedThreadActions } from './useArchivedThreadActions'

const props = defineProps<{ actions: ArchivedThreadActions }>()
const open = ref(false)
const busy = ref(false)
const status = ref('')
const candidates = ref(new Map<string, string>())
const date = ref(before(30))
let disposed = false
onBeforeUnmount(() => { disposed = true })

function before(days: number) {
  const day = new Date()
  day.setDate(day.getDate() - days)
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-')
}

function reset() {
  candidates.value.clear()
  status.value = ''
}

async function scan(remove: boolean) {
  const cutoff = new Date(date.value + 'T00:00:00').getTime()
  if (busy.value || !Number.isFinite(cutoff) || date.value > before(0)) return
  busy.value = true
  status.value = t('Loading titles...')
  const removed = new Set<string>()
  const unsubscribe = props.actions.subscribeRemoved(id => removed.add(id))
  try {
    const current = await archivedBefore(cutoff, () => disposed)
    if (!remove) {
      candidates.value = current
      status.value = t('{count} archived conversations. Permanent deletion keeps project files.', { count: current.size })
      return
    }
    const confirmed = candidates.value
    const failed = new Map<string, string>()
    let deleted = 0
    let skipped = 0
    for (const [id, updated] of confirmed) {
      if (disposed) return
      status.value = t('Deleting...') + ' ' + (deleted + skipped + failed.size + 1) + '/' + confirmed.size
      if (removed.has(id) || current.get(id) !== updated || props.actions.pending.value.has(id)) skipped++
      else if (await props.actions.deleteConfirmed(id)) deleted++
      else failed.set(id, updated)
    }
    candidates.value = failed
    status.value = t('Deleted {deleted}, skipped {skipped}, failed {failed}', { deleted, skipped, failed: failed.size })
  } catch (error) {
    status.value = String(error)
  } finally {
    unsubscribe()
    busy.value = false
  }
}
</script>
