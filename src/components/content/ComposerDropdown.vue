<template>
  <div ref="rootRef" class="composer-dropdown">
    <button
      class="composer-dropdown-trigger"
      type="button"
      :title="triggerAccessibleLabel"
      :aria-label="compact || !triggerLabel ? triggerAccessibleLabel : undefined"
      :aria-expanded="isOpen"
      :disabled="disabled"
      @click="onToggle"
    >
      <span v-if="triggerLabel && !compact" class="mr-auto shrink-0 pr-2 font-medium">{{ triggerLabel }}</span>
      <component :is="selectedPrefixIcon" v-if="selectedPrefixIcon" class="composer-dropdown-prefix-icon" />
      <span v-if="!iconOnly" class="composer-dropdown-value">{{ selectedLabel }}</span>
      <IconTablerChevronDown class="composer-dropdown-chevron" />
    </button>

    <Teleport :to="ownerDocument?.body ?? 'body'" :disabled="!teleportMenu">
    <div
      v-if="isOpen"
      ref="menuWrapRef"
      class="composer-dropdown-menu-wrap"
      :class="{
        'composer-dropdown-menu-wrap-up': openDirection === 'up',
        'composer-dropdown-menu-wrap-down': openDirection === 'down',
        'composer-dropdown-menu-wrap-teleported': teleportMenu,
      }"
      :style="menuWrapStyle"
    >
      <div ref="menuRef" class="composer-dropdown-menu">
        <div v-if="enableSearch" class="composer-dropdown-search-wrap">
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            class="composer-dropdown-search-input"
            type="text"
            :placeholder="searchPlaceholderText"
            :aria-label="searchPlaceholderText"
            @keydown.enter.prevent="onCreate"
            @keydown.esc.prevent="onEscapeSearch"
          />
        </div>

        <button
          v-if="createLabel"
          class="composer-dropdown-create"
          type="button"
          :disabled="busy || !canCreate"
          @click="onCreate"
        >
          {{ duplicateQuery ? duplicateLabel : createLabel }}<template v-if="canCreate"> · {{ searchQuery.trim() }}</template>
        </button>
        <p v-if="error" class="composer-dropdown-error" role="alert">{{ error }}</p>

        <ul class="composer-dropdown-options" role="listbox">
          <li v-for="option in filteredOptions" :key="option.value" class="composer-dropdown-option-row">
            <button
              class="composer-dropdown-option"
              :class="{ 'is-selected': option.value === modelValue }"
              type="button"
              @click="onSelect(option.value)"
            >
              {{ option.label }}
            </button>
            <button
              v-if="option.removable"
              class="composer-dropdown-remove"
              type="button"
              :disabled="busy"
              :aria-label="`${removeLabel} ${option.label}`"
              :title="`${removeLabel} ${option.label}`"
              @click.stop="emit('remove', option.value)"
            >×</button>
          </li>
          <li v-if="filteredOptions.length === 0" class="composer-dropdown-empty">
            {{ emptyText }}
          </li>
        </ul>

      </div>
    </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type Component } from 'vue'
import IconTablerChevronDown from '../icons/IconTablerChevronDown.vue'

type DropdownOption = {
  value: string
  label: string
  removable?: boolean
}

const props = defineProps<{
  modelValue: string
  ownerDocument?: Document
  options: DropdownOption[]
  placeholder?: string
  triggerLabel?: string
  compact?: boolean
  disabled?: boolean
  selectedPrefixIcon?: Component | null
  iconOnly?: boolean
  teleportMenu?: boolean
  openDirection?: 'up' | 'down'
  menuAlign?: 'start' | 'end'
  enableSearch?: boolean
  disableSearchAutofocus?: boolean
  searchPlaceholder?: string
  emptyLabel?: string
  createLabel?: string
  duplicateLabel?: string
  removeLabel?: string
  busy?: boolean
  error?: string
  createOption?: (value: string) => Promise<void>
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  remove: [value: string]
}>()

const rootRef = ref<HTMLElement | null>(null)
const menuWrapRef = ref<HTMLElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const isOpen = ref(false)
const searchQuery = ref('')
const menuWrapStyle = ref<Record<string, string>>({})
let isLayoutListenerAttached = false

const selectedLabel = computed(() => {
  const selected = props.options.find((option) => option.value === props.modelValue)
  if (selected) return selected.label
  return props.placeholder?.trim() || ''
})

const openDirection = computed(() => props.openDirection ?? 'down')
const menuAlign = computed(() => props.menuAlign ?? 'start')
const iconOnly = computed(() => props.iconOnly === true)
const enableSearch = computed(() => props.enableSearch === true)
const searchPlaceholderText = computed(() => props.searchPlaceholder?.trim() || 'Quick search projects')
const emptyText = computed(() => props.emptyLabel?.trim() || 'No results')
const triggerAccessibleLabel = computed(() => {
  const label = selectedLabel.value || props.placeholder?.trim() || 'Select option'
  return props.compact && props.triggerLabel && label !== props.triggerLabel ? `${props.triggerLabel} · ${label}` : label
})
const filteredOptions = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  if (!query) return props.options
  return props.options.filter((option) => {
    return option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query)
  })
})
const duplicateQuery = computed(() => props.options.some((option) => option.value === searchQuery.value.trim()))
const canCreate = computed(() => Boolean(searchQuery.value.trim()) && !duplicateQuery.value && !/[\u0000-\u001f\u007f]/u.test(searchQuery.value))

async function onCreate(): Promise<void> {
  if (!props.createOption || props.busy || !canCreate.value) return
  try {
    await props.createOption(searchQuery.value.trim())
    searchQuery.value = ''
    isOpen.value = false
  } catch {
    // Preserve the input so a failed save can be retried.
  }
}

function onToggle(): void {
  if (props.disabled) return
  isOpen.value = !isOpen.value
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function updateMenuPosition(): void {
  if (!isOpen.value) return
  const root = rootRef.value
  if (!root || typeof window === 'undefined') return

  const rect = root.getBoundingClientRect()
  const ownerWindow = root.ownerDocument.defaultView ?? window
  const viewportWidth = ownerWindow.innerWidth
  const viewportHeight = ownerWindow.innerHeight
  const viewportPadding = 8
  const gap = 8
  const maxMenuWidth = Math.max(0, viewportWidth - viewportPadding * 2)
  const measuredWidth = menuRef.value?.offsetWidth ?? menuWrapRef.value?.offsetWidth ?? 224
  const measuredHeight = menuRef.value?.offsetHeight ?? menuWrapRef.value?.offsetHeight ?? 0
  const menuWidth = Math.min(measuredWidth, maxMenuWidth)
  const maxLeft = Math.max(viewportPadding, viewportWidth - menuWidth - viewportPadding)
  const desiredLeft = menuAlign.value === 'end' ? rect.right - menuWidth : rect.left
  const left = clamp(desiredLeft, viewportPadding, maxLeft)

  let top = openDirection.value === 'up'
    ? rect.top - measuredHeight - gap
    : rect.bottom + gap
  if (measuredHeight > 0 && top + measuredHeight > viewportHeight - viewportPadding) {
    top = viewportHeight - measuredHeight - viewportPadding
  }
  top = Math.max(viewportPadding, top)

  menuWrapStyle.value = {
    position: 'fixed',
    left: `${left}px`,
    right: 'auto',
    top: `${top}px`,
    bottom: 'auto',
    width: `${menuWidth}px`,
  }
}

function addLayoutListeners(): void {
  if (isLayoutListenerAttached || typeof window === 'undefined') return
  layoutWindow = props.ownerDocument?.defaultView ?? window
  layoutWindow.addEventListener('resize', updateMenuPosition)
  layoutWindow.addEventListener('scroll', updateMenuPosition, true)
  if (props.compact) {
    layoutWindow.addEventListener('focusin', onOutsideInteraction)
    layoutWindow.addEventListener('keydown', onCompactEscape, true)
  }
  isLayoutListenerAttached = true
}

function removeLayoutListeners(): void {
  if (!isLayoutListenerAttached || typeof window === 'undefined') return
  layoutWindow?.removeEventListener('resize', updateMenuPosition)
  layoutWindow?.removeEventListener('scroll', updateMenuPosition, true)
  layoutWindow?.removeEventListener('focusin', onOutsideInteraction)
  layoutWindow?.removeEventListener('keydown', onCompactEscape, true)
  layoutWindow = null
  isLayoutListenerAttached = false
}

function onSelect(value: string): void {
  emit('update:modelValue', value)
  isOpen.value = false
  searchQuery.value = ''
}

function onEscapeSearch(): void {
  if (searchQuery.value.length > 0) {
    searchQuery.value = ''
    return
  }
  isOpen.value = false
}

function onCompactEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  isOpen.value = false
  rootRef.value?.querySelector('button')?.focus()
}

function onOutsideInteraction(event: Event): void {
  if (!isOpen.value) return
  const root = rootRef.value
  if (!root) return

  const target = event.target
  if (!target) return
  if (root.contains(target as Node) || menuWrapRef.value?.contains(target as Node)) return
  isOpen.value = false
  searchQuery.value = ''
}

watch(isOpen, (open) => {
  if (!open) {
    if (props.compact) searchQuery.value = ''
    removeLayoutListeners()
    menuWrapStyle.value = {}
    return
  }
  addLayoutListeners()
  nextTick(() => {
    updateMenuPosition()
    ;(props.ownerDocument?.defaultView ?? window).requestAnimationFrame(updateMenuPosition)
    if (enableSearch.value && !props.disableSearchAutofocus) searchInputRef.value?.focus()
  })
})

watch(() => [filteredOptions.value.length, props.error, props.busy], () => {
  if (isOpen.value) void nextTick(updateMenuPosition)
})

let layoutWindow: Window | null = null
watch(() => props.ownerDocument?.defaultView ?? window, (ownerWindow, _previous, onCleanup) => {
  isOpen.value = false
  removeLayoutListeners()
  ownerWindow.addEventListener('pointerdown', onOutsideInteraction)
  onCleanup(() => ownerWindow.removeEventListener('pointerdown', onOutsideInteraction))
}, { immediate: true })

onBeforeUnmount(() => {
  removeLayoutListeners()
})
</script>

<style scoped>
@reference "tailwindcss";

.composer-dropdown {
  @apply relative inline-flex min-w-0;
}

.composer-dropdown-trigger {
  @apply inline-flex min-h-7 min-w-0 items-center gap-1 border-0 bg-transparent px-0 py-0.5 text-sm leading-tight text-zinc-500 outline-none transition;
}

.composer-dropdown-prefix-icon {
  @apply h-3.5 w-3.5 shrink-0 text-amber-500;
}

.composer-dropdown-trigger:disabled {
  @apply cursor-not-allowed text-zinc-500;
}

.composer-dropdown-value {
  @apply whitespace-nowrap text-left truncate pb-px;
}

.composer-dropdown-chevron {
  @apply mt-px h-3.5 w-3.5 shrink-0 text-zinc-500;
}

.composer-dropdown-menu-wrap {
  @apply absolute left-0 z-50;
}

.composer-dropdown-menu-wrap.composer-dropdown-menu-wrap-teleported {
  @apply z-[270];
}

.composer-dropdown-menu-wrap-down {
  @apply top-[calc(100%+8px)];
}

.composer-dropdown-menu-wrap-up {
  @apply bottom-[calc(100%+8px)];
}

.composer-dropdown-menu {
  @apply m-0 min-w-56 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg;
}

.composer-dropdown-search-wrap {
  @apply px-1 pb-1;
}

.composer-dropdown-search-input {
  @apply w-full rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-800 outline-none transition focus:border-zinc-400;
}

.composer-dropdown-options {
  @apply m-0 max-h-56 list-none overflow-y-auto p-0;
}

.composer-dropdown-option {
  @apply flex w-full items-center rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-sm text-zinc-700 transition hover:bg-zinc-100;
}

.composer-dropdown-option.is-selected {
  @apply bg-zinc-100;
}

.composer-dropdown-empty {
  @apply px-2 py-1.5 text-xs text-zinc-500;
}

.composer-dropdown-option-row {
  @apply flex items-center;
}

.composer-dropdown-option-row .composer-dropdown-option {
  @apply min-w-0 flex-1 break-all;
}

.composer-dropdown-create {
  @apply w-full break-all rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-xs text-zinc-700 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50;
}

.composer-dropdown-remove {
  @apply flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border-0 bg-transparent text-lg text-zinc-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50;
}

.composer-dropdown-error {
  @apply m-0 break-words px-2 py-1 text-xs text-red-600;
}
</style>
