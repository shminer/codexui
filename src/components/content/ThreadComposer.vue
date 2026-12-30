<template>
  <form class="thread-composer" @submit.prevent="onSubmit(isTurnInProgress ? activeInProgressMode : 'steer')">
    <div v-if="turnThroughputText" class="thread-composer-status-row">
      <div class="thread-composer-metrics" role="status">
        <button type="button" class="thread-composer-throughput" :aria-label="`${turnThroughputText}. ${t('Prefill is client-observed time to first text; decode measures text streaming; average covers the full turn.')}`">
          {{ turnThroughputText }}
        </button>
        <div class="thread-composer-throughput-details">
          {{ turnThroughputText }}<br>
          {{ t('Prefill is client-observed time to first text; decode measures text streaming; average covers the full turn.') }}
        </div>
      </div>
    </div>
    <slot v-if="!isComposerExpanded" name="queue" />
    <div
      class="thread-composer-shell"
      :class="{
        'thread-composer-shell--compact': isMobile && !isComposerExpanded,
        'thread-composer-shell--no-top-radius': hasQueueAbove && !isComposerExpanded,
        'thread-composer-shell--drag-active': isDragActive,
      }"
    >
      <div v-if="selectedImages.length > 0" class="thread-composer-attachments">
        <div v-for="image in selectedImages" :key="image.id" class="thread-composer-attachment">
          <img class="thread-composer-attachment-image" :src="image.url" :alt="image.name || 'Selected image'" />
          <button
            class="thread-composer-attachment-remove"
            type="button"
            :aria-label="`Remove ${image.name || 'image'}`"
            :disabled="isInteractionDisabled"
            @click="removeImage(image.id)"
          >
            x
          </button>
        </div>
      </div>

      <div v-if="folderUploadGroups.length > 0" class="thread-composer-folder-chips">
        <span v-for="group in folderUploadGroups" :key="group.id" class="thread-composer-folder-chip">
          <IconTablerFolder class="thread-composer-folder-chip-icon" />
          <span class="thread-composer-folder-chip-name" :title="group.name">{{ group.name }}</span>
          <span class="thread-composer-folder-chip-meta">
            <template v-if="group.isUploading">
              {{ getFolderUploadPercent(group) }}% uploading ({{ group.processed }}/{{ group.total }})
            </template>
            <template v-else>
              {{ group.filePaths.length }} file{{ group.filePaths.length === 1 ? '' : 's' }}
            </template>
          </span>
          <button
            class="thread-composer-folder-chip-remove"
            type="button"
            :aria-label="`Remove folder ${group.name}`"
            :disabled="isInteractionDisabled"
            @click="removeFolderAttachment(group.id)"
          >×</button>
        </span>
      </div>

      <div v-if="standaloneFileAttachments.length > 0" class="thread-composer-file-chips">
        <span v-for="att in standaloneFileAttachments" :key="att.fsPath" class="thread-composer-file-chip">
          <IconTablerFilePencil class="thread-composer-file-chip-icon" />
          <span class="thread-composer-file-chip-name" :title="att.fsPath">{{ att.label }}</span>
          <button
            class="thread-composer-file-chip-remove"
            type="button"
            :aria-label="`Remove ${att.label}`"
            :disabled="isInteractionDisabled"
            @click="removeFileAttachment(att.fsPath)"
          >×</button>
        </span>
      </div>

      <div v-if="selectedSkills.length > 0" class="thread-composer-skill-chips">
        <span v-for="skill in selectedSkills" :key="skill.path" class="thread-composer-skill-chip">
          <button
            class="thread-composer-skill-chip-name"
            type="button"
            :title="skillMarkdownPath(skill.path)"
            :aria-label="`Open ${skill.displayName || skill.name} SKILL.md`"
            @click="openSkillMarkdown(skill)"
          >
            {{ skill.displayName || skill.name }}
          </button>
          <button
            class="thread-composer-skill-chip-remove"
            type="button"
            :aria-label="`Remove skill ${skill.displayName || skill.name}`"
            @click="removeSkill(skill.path)"
          >×</button>
        </span>
      </div>

      <div
        class="thread-composer-input-wrap"
        :class="{
          'thread-composer-input-wrap--drag-active': isDragActive,
          'thread-composer-input-wrap--expanded': isComposerExpanded,
        }"
        @dragenter="onInputDragEnter"
        @dragover="onInputDragOver"
        @dragleave="onInputDragLeave"
        @drop="onInputDrop"
      >
        <div v-if="isDragActive" class="thread-composer-drop-overlay" aria-hidden="true">
          <span class="thread-composer-drop-overlay-copy">Drop images or files</span>
        </div>
        <div v-if="mention" ref="mentionListRef" class="thread-composer-file-mentions">
          <template v-if="suggestions.length > 0">
            <button
              v-for="(item, index) in suggestions"
              :key="item.path"
              class="thread-composer-file-mention-row"
              :class="{ 'is-active': index === highlightedIndex }"
              :aria-current="index === highlightedIndex"
              type="button"
              @mousedown.prevent
              @click="applyMention(item)"
            >
              <span v-if="'name' in item" class="min-w-0">
                <span class="block truncate font-medium">/{{ item.name }}</span>
                <span v-if="item.description" class="block truncate opacity-70">{{ item.description }}</span>
              </span>
              <span
                v-else-if="getMentionBadgeText(item.path)"
                class="thread-composer-file-mention-icon-badge"
                :class="`is-${getMentionBadgeClass(item.path)}`"
              >
                {{ getMentionBadgeText(item.path) }}
              </span>
              <span v-else-if="isMarkdownFile(item.path)" class="thread-composer-file-mention-icon-markdown">↓</span>
              <IconTablerFilePencil v-else class="thread-composer-file-mention-icon-file" />
              <span v-if="!mention.skill" class="thread-composer-file-mention-text">
                <span class="thread-composer-file-mention-name">{{ getMentionFileName(item.path) }}</span>
                <span v-if="getMentionDirName(item.path)" class="thread-composer-file-mention-dir">{{ getMentionDirName(item.path) }}</span>
              </span>
            </button>
          </template>
          <div v-else class="thread-composer-file-mention-empty">{{ t(mention.skill ? 'No matching skills' : 'No matching files') }}</div>
        </div>
        <textarea
          ref="inputRef"
          v-model="draft"
          rows="1"
          class="thread-composer-input"
          :class="{ 'thread-composer-input--with-toggle': hasExpandedComposerToggle && !selectedSkills.length }"
          :placeholder="placeholderText"
          :disabled="isInteractionDisabled"
          @input="onInputChange"
          @click="updateMention"
          @keyup.left.right.home.end="updateMention"
          @keydown="onInputKeydown"
          @paste="onInputPaste"
        />
        <button
          v-if="hasExpandedComposerToggle"
          class="thread-composer-expand"
          type="button"
          :aria-expanded="isComposerExpanded"
          :aria-label="isComposerExpanded ? t('Exit full screen composer') : t('Expand composer')"
          :title="isComposerExpanded ? t('Exit full screen composer') : t('Expand composer')"
          :disabled="isInteractionDisabled"
          @mousedown.prevent
          @click="toggleComposerExpanded"
        >
          <svg class="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path v-if="isComposerExpanded" d="M14.5 1.5 9.5 6.5m0-5v5h5M1.5 14.5l5-5m-5 0h5v5" />
            <path v-else d="M9.5 6.5l5-5m-5 0h5v5M6.5 9.5l-5 5m0-5v5h5" />
          </svg>
        </button>
      </div>

      <div class="thread-composer-controls">
        <div ref="attachMenuRootRef" class="thread-composer-attach">
          <button
            class="thread-composer-attach-trigger"
            type="button"
            :aria-label="t('Add photos & files')"
            :disabled="isInteractionDisabled"
            @click="toggleAttachMenu"
          >
            +
          </button>

          <div v-if="isAttachMenuOpen" class="thread-composer-attach-menu">
            <button
              class="thread-composer-attach-item"
              type="button"
              :disabled="isInteractionDisabled"
              @click="triggerPhotoLibrary"
            >
              {{ t('Add photos & files') }}
            </button>
            <button
              class="thread-composer-attach-item"
              type="button"
              :disabled="isInteractionDisabled"
              @click="triggerFolderPicker"
            >
              {{ t('Add folder') }}
            </button>
            <button
              class="thread-composer-attach-item"
              type="button"
              :disabled="isInteractionDisabled"
              @click="triggerCameraCapture"
            >
              {{ t('Take photo') }}
            </button>
            <div class="thread-composer-attach-separator" />
            <div class="thread-composer-attach-mode">
              <span class="thread-composer-attach-mode-label">{{ t('In-progress send') }}</span>
              <div class="thread-composer-attach-mode-buttons">
                <button
                  class="thread-composer-attach-mode-button"
                  :class="{ 'is-active': activeInProgressMode === 'steer' }"
                  type="button"
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                  :title="t('Steer immediately (Ctrl/Command+Enter)')"
                  :disabled="isInteractionDisabled"
                  @click="setActiveInProgressMode('steer')"
                >
                  {{ t('Steer') }}
                </button>
                <button
                  class="thread-composer-attach-mode-button"
                  :class="{ 'is-active': activeInProgressMode === 'queue' }"
                  type="button"
                  :disabled="isInteractionDisabled"
                  @click="setActiveInProgressMode('queue')"
                >
                  {{ t('Queue') }}
                </button>
              </div>
            </div>
            <div class="thread-composer-attach-separator" />
            <button
              class="thread-composer-attach-setting"
              type="button"
              role="switch"
              :aria-checked="selectedSpeedMode === 'fast'"
              :aria-label="`${t('Fast mode')} ${selectedSpeedMode === 'fast' ? t('enabled') : t('disabled')}`"
              :disabled="isSpeedToggleDisabled"
              @click="onToggleSpeedMode"
            >
              <span class="thread-composer-attach-setting-copy">
                <span class="thread-composer-attach-setting-label">{{ t('Fast mode') }}</span>
                <span class="thread-composer-attach-setting-description">{{ speedModeDescription }}</span>
              </span>
              <span
                class="thread-composer-attach-switch"
                :class="{
                  'is-on': selectedSpeedMode === 'fast',
                  'is-busy': isUpdatingSpeedMode,
                  'is-disabled': isSpeedToggleDisabled,
                }"
              />
            </button>
            <button
              class="thread-composer-attach-setting"
              type="button"
              role="switch"
              :aria-checked="isPlanModeSelected"
              :aria-label="isPlanModeSelected ? t('Disable plan mode') : t('Enable plan mode')"
              :disabled="isComposerConfigDisabled"
              @click="toggleCollaborationMode"
            >
              <span class="thread-composer-attach-setting-copy">
                <span class="thread-composer-attach-setting-label">{{ t('Plan mode') }}</span>
                <span class="thread-composer-attach-setting-description">{{ t('Agent proposes a plan before acting') }}</span>
              </span>
              <span
                class="thread-composer-attach-switch"
                :class="{ 'is-on': isPlanModeSelected }"
              />
            </button>
            <button
              class="thread-composer-attach-setting"
              type="button"
              :aria-expanded="isGoalPanelOpen"
              :disabled="!goalAvailable || isGoalLoading"
              @click="toggleGoalPanel"
            >
              <span class="thread-composer-attach-setting-copy">
                <span class="thread-composer-attach-setting-label">{{ t('Goal') }}</span>
                <span class="thread-composer-attach-setting-description">{{ goalSummary }}</span>
              </span>
              <span v-if="goalAvailable && goal" class="thread-composer-goal-status" :data-status="goal.status">
                {{ goalStatusLabel }}
              </span>
            </button>
            <div v-if="isGoalPanelOpen && goalAvailable" class="thread-composer-goal-panel">
              <template v-if="goalError && !goal">
                <p class="thread-composer-goal-error" role="alert">{{ goalError }}</p>
                <div class="thread-composer-goal-actions">
                  <button class="thread-composer-goal-action" type="button" :disabled="isGoalLoading" @click="emit('reload-goal')">
                    {{ t('Retry') }}
                  </button>
                </div>
              </template>
              <template v-else-if="isGoalEditing || !goal">
                <textarea
                  ref="goalInputRef"
                  v-model="goalDraft"
                  class="thread-composer-goal-input"
                  :aria-label="t('Goal objective')"
                  :placeholder="t('Goal objective')"
                  :disabled="isGoalUpdating"
                  @input="limitGoalDraft"
                  @keydown.meta.enter.prevent="submitGoal"
                  @keydown.ctrl.enter.prevent="submitGoal"
                />
                <label class="thread-composer-goal-budget-field">
                  <span>{{ t('Token budget') }}</span>
                  <input
                    v-model="goalTokenBudgetDraft"
                    class="thread-composer-goal-budget-input"
                    type="number"
                    min="0"
                    :max="Number.MAX_SAFE_INTEGER"
                    step="1"
                    :placeholder="t('Unlimited')"
                    :disabled="isGoalUpdating"
                    :aria-invalid="parsedGoalTokenBudget === undefined"
                    @keydown.meta.enter.prevent="submitGoal"
                    @keydown.ctrl.enter.prevent="submitGoal"
                  />
                </label>
                <div class="thread-composer-goal-actions">
                  <button
                    class="thread-composer-goal-action is-primary"
                    type="button"
                    :disabled="isGoalUpdating || goalDraft.trim().length === 0 || parsedGoalTokenBudget === undefined"
                    @click="submitGoal"
                  >
                    {{ isGoalUpdating ? t('Saving…') : t('Save') }}
                  </button>
                  <button
                    class="thread-composer-goal-action"
                    type="button"
                    :disabled="isGoalUpdating"
                    @click="cancelGoalEdit"
                  >
                    {{ t('Cancel') }}
                  </button>
                </div>
                <p v-if="goalError" class="thread-composer-goal-error" role="alert">{{ goalError }}</p>
              </template>
              <template v-else>
                <p class="thread-composer-goal-objective">{{ goal.objective }}</p>
                <dl class="thread-composer-goal-usage">
                  <div>
                    <dt>{{ t('Time used') }}</dt>
                    <dd>{{ goalElapsedText }}</dd>
                  </div>
                  <div>
                    <dt>{{ t('Tokens used') }}</dt>
                    <dd>{{ formatCompactTokenCount(goal.tokensUsed) }}</dd>
                  </div>
                  <div v-if="goal.tokenBudget !== null">
                    <dt>{{ t('Token budget') }}</dt>
                    <dd>{{ formatCompactTokenCount(goal.tokenBudget) }}</dd>
                  </div>
                </dl>
                <p v-if="goalError" class="thread-composer-goal-error" role="alert">{{ goalError }}</p>
                <div class="thread-composer-goal-actions">
                  <button class="thread-composer-goal-action" type="button" :disabled="isGoalUpdating" @click="beginGoalEdit">
                    {{ t('Edit') }}
                  </button>
                  <button
                    v-if="goal.status === 'active'"
                    class="thread-composer-goal-action"
                    type="button"
                    :disabled="isGoalUpdating"
                    @click="emit('pause-goal')"
                  >
                    {{ t('Pause') }}
                  </button>
                  <button
                    v-else-if="goalCanResume"
                    class="thread-composer-goal-action"
                    type="button"
                    :disabled="isGoalUpdating"
                    @click="emit('resume-goal')"
                  >
                    {{ t('Resume') }}
                  </button>
                  <button class="thread-composer-goal-action is-danger" type="button" :disabled="isGoalUpdating" @click="emit('clear-goal')">
                    {{ t('Clear') }}
                  </button>
                </div>
              </template>
            </div>
            <div class="thread-composer-attach-separator" />
            <div
              class="thread-composer-token-usage"
              role="status"
              aria-live="polite"
              :title="cumulativeThreadTokenTitle"
            >
              <span class="thread-composer-attach-setting-copy">
                <span class="thread-composer-attach-setting-label">{{ t('Tokens used') }}</span>
                <span class="thread-composer-attach-setting-description">{{ t('Cumulative thread usage') }}</span>
              </span>
              <span class="thread-composer-token-usage-value">{{ cumulativeThreadTokenText }}</span>
            </div>
          </div>
        </div>

        <div ref="configRootRef" class="thread-composer-settings" @keydown.esc="isConfigOpen = false">
          <button
            type="button"
            class="thread-composer-config-trigger"
            :disabled="isComposerConfigDisabled"
            :aria-expanded="isConfigOpen"
            @click="isConfigOpen = !isConfigOpen"
          >
            <IconTablerBolt v-if="selectedSpeedMode === 'fast'" class="size-3.5 shrink-0 text-amber-500" />
            <span class="min-w-0 wrap-anywhere">{{ selectedModel ? formatModelLabel(selectedModel) : t('Model') }}</span>
            <span class="shrink-0 border-l border-current/20 pl-1.5">{{ selectedReasoningEffort ? reasoningLabels[selectedReasoningEffort] : t('Thinking') }}</span>
            <IconTablerChevronDown class="size-3.5 shrink-0" :class="{ 'rotate-180': isConfigOpen }" />
          </button>
          <div v-if="isConfigOpen" class="thread-composer-attach-menu thread-composer-config">
            <ComposerDropdown
              :trigger-label="t('Model')"
              :owner-document="ownerDocument"
              class="thread-composer-control"
              :model-value="selectedModel"
              :options="modelOptions"
              :selected-prefix-icon="selectedSpeedMode === 'fast' ? IconTablerBolt : null"
              :placeholder="selectedModel ? formatModelLabel(selectedModel) : t('Model')"
              open-direction="up"
              :disabled="isComposerConfigDisabled"
              enable-search
              :search-placeholder="t('Search models...')"
              :create-label="addModel ? t('Add model') : undefined"
              :duplicate-label="t('Model already exists')"
              :remove-label="t('Remove model')"
              :busy="isSavingModel"
              :error="modelError ? t(modelError) : ''"
              :create-option="createModel"
              :empty-label="t('No results')"
              @remove="removeModel"
              @update:model-value="onModelSelect"
            />

            <ComposerSearchDropdown
              :trigger-label="t('Skills')"
              :display-label-override="!selectedSkills.length ? t('Select skill') : undefined"
              :owner-document="ownerDocument"
              class="thread-composer-control"
              :options="skillDropdownOptions"
              :selected-values="selectedSkillPaths"
              :placeholder="t('Skills')"
              :search-placeholder="t('Search skills and prompts...')"
              :create-label="t('Add new prompt')"
              :allow-remove="true"
              :remove-label="t('Remove prompt')"
              open-direction="up"
              :disabled="isComposerConfigDisabled"
              @toggle="onSkillDropdownToggle"
              @create="onCreatePrompt"
              @remove="onRemovePrompt"
            />

            <ComposerDropdown
              :trigger-label="t('Thinking')"
              :owner-document="ownerDocument"
              class="thread-composer-control"
              :model-value="selectedReasoningEffort"
              :options="reasoningOptions"
              :placeholder="t('Thinking')"
              open-direction="up"
              :disabled="isComposerConfigDisabled"
              @update:model-value="onReasoningEffortSelect"
            />
          </div>
        </div>

        <div class="thread-composer-actions">
          <button
            v-if="allowSideConversation !== false"
            class="thread-composer-side"
            :class="{ 'thread-composer-side--active': sideConversationOpen }"
            type="button"
            :aria-label="sideConversationButtonLabel"
            :title="sideConversationButtonLabel"
            :disabled="isInteractionDisabled || !sideConversationAvailable || sideConversationOpen"
            @click="emit('open-side-conversation')"
          >
            <IconTablerLayoutSidebar class="thread-composer-side-icon" />
          </button>

          <button
            v-if="isTurnInProgress && !hasSubmitContent"
            class="thread-composer-stop"
            type="button"
            :aria-label="isStopPending ? t('Saving thread before stop is available') : t('Stop')"
            :title="isStopPending ? t('Saving thread before stop is available') : t('Stop')"
            :disabled="disabled || !activeThreadId || isInterruptingTurn || isStopPending"
            @click="onInterrupt"
          >
            <span v-if="isStopPending" class="thread-composer-stop-spinner" aria-hidden="true" />
            <IconTablerPlayerStopFilled v-else class="thread-composer-stop-icon" />
          </button>
          <button
            v-else
            class="thread-composer-submit"
            :class="{ 'thread-composer-submit--queue': isTurnInProgress && activeInProgressMode === 'queue' }"
            type="button"
            :aria-label="isTurnInProgress && activeInProgressMode === 'queue' ? t('Queue message') : t('Send message')"
            :title="isTurnInProgress ? `${t('Send')} ${activeInProgressMode === 'queue' ? t('Queue') : t('Steer')}` : t('Send')"
            :disabled="!canSubmit"
            @click="onSubmit(isTurnInProgress ? activeInProgressMode : 'steer')"
          >
            <IconTablerArrowUp class="thread-composer-submit-icon" />
          </button>
        </div>
      </div>

    </div>
    <input
      ref="photoLibraryInputRef"
      class="thread-composer-hidden-input"
      type="file"
      multiple
      :disabled="isInteractionDisabled"
      @change="onPhotoLibraryChange"
    />
    <input
      ref="cameraCaptureInputRef"
      class="thread-composer-hidden-input"
      type="file"
      accept="image/*"
      capture="environment"
      :disabled="isInteractionDisabled"
      @change="onCameraCaptureChange"
    />
    <input
      ref="folderPickerInputRef"
      class="thread-composer-hidden-input"
      type="file"
      multiple
      webkitdirectory
      directory
      :disabled="isInteractionDisabled"
      @change="onFolderPickerChange"
    />
  </form>
</template>

<script setup lang="ts">
import { encodeLocalPathForUrl, getPathLeafName as getMentionFileName, getPathParent as getMentionDirName, normalizeSkillMarkdownPath as skillMarkdownPath } from '../../pathUtils.js'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  CollaborationModeKind,
  CollaborationModeOption,
  ReasoningEffort,
  SpeedMode,
  UiRateLimitSnapshot,
  UiRateLimitWindow,
  UiThreadTokenUsage,
  UiThreadGoal,
  UiTokenUsageBreakdown,
} from '../../types/codex'
import { DEFAULT_REASONING_EFFORTS } from '../../types/codex'
import { useMobile } from '../../composables/useMobile'
import { useUiLanguage } from '../../composables/useUiLanguage'
import {
  createComposerPrompt,
  getComposerPrompts,
  removeComposerPrompt,
  searchComposerFiles,
  uploadFile,
  type ComposerFileSuggestion,
  type ComposerPromptInfo,
} from '../../api/codexGateway'
import IconTablerArrowUp from '../icons/IconTablerArrowUp.vue'
import IconTablerBolt from '../icons/IconTablerBolt.vue'
import IconTablerChevronDown from '../icons/IconTablerChevronDown.vue'
import IconTablerFilePencil from '../icons/IconTablerFilePencil.vue'
import IconTablerFolder from '../icons/IconTablerFolder.vue'
import IconTablerLayoutSidebar from '../icons/IconTablerLayoutSidebar.vue'
import IconTablerPlayerStopFilled from '../icons/IconTablerPlayerStopFilled.vue'
import ComposerDropdown from './ComposerDropdown.vue'
import ComposerSearchDropdown from './ComposerSearchDropdown.vue'
import { readComposerMention } from './composerMention'
import { readComposerSubmitShortcut, resolveComposerSteerAction } from './composerSubmitShortcut'

type SkillSourceBadge = {
  badge: string
  badgeLabel: string
  badgeTone: 'repo' | 'system' | 'plugin' | 'user' | 'prompt'
}

type SkillItem = { name: string; displayName?: string; description: string; path: string; scope?: string; enabled?: boolean }

const props = withDefaults(defineProps<{
  activeThreadId: string
  ownerDocument?: Document
  persistDraft?: boolean
  initialDraft?: ComposerDraftPayload
  allowGoal?: boolean
  allowSideConversation?: boolean
  cwd?: string
  collaborationModes?: CollaborationModeOption[]
  selectedCollaborationMode: CollaborationModeKind
  models: string[]
  removableModels?: string[]
  addModel?: (modelId: string, threadId: string) => Promise<void>
  deleteModel?: (modelId: string) => Promise<void>
  isSavingModel?: boolean
  modelError?: string
  selectedModel: string
  supportedReasoningEfforts?: ReasoningEffort[]
  selectedReasoningEffort: ReasoningEffort | ''
  selectedSpeedMode: SpeedMode
  skills?: SkillItem[]
  threadTokenUsage?: UiThreadTokenUsage | null
  turnThroughput?: {
    outputTokens: number | null
    inputTokens: number | null
    reasoningOutputTokens: number | null
    prefillDurationMs: number | null
    decodeDurationMs: number
    decodeSegmentCount: number
    startedAtMs: number
    durationMs: number | null
    durationText: string
  } | null
  codexQuota?: UiRateLimitSnapshot | null
  isTurnInProgress?: boolean
  isStopPending?: boolean
  isInterruptingTurn?: boolean
  isUpdatingSpeedMode?: boolean
  disabled?: boolean
  hasQueueAbove?: boolean
  sendWithEnter?: boolean
  inProgressSubmitMode?: 'steer' | 'queue'
  sideConversationAvailable?: boolean
  sideConversationOpen?: boolean
  goal?: UiThreadGoal | null
  goalObservedAtMs?: number
  goalActiveTurnStartedAtMs?: number
  isGoalLoading?: boolean
  isGoalUpdating?: boolean
  goalError?: string
}>(), {
  persistDraft: true,
  allowGoal: true,
  allowSideConversation: true,
})

export type FileAttachment = { label: string; path: string; fsPath: string }

export type ComposerDraftPayload = {
  text: string
  imageUrls: string[]
  fileAttachments: FileAttachment[]
  skills: Array<{ name: string; path: string }>
}

export type SubmitPayload = {
  text: string
  imageUrls: string[]
  fileAttachments: FileAttachment[]
  skills: Array<{ name: string; path: string }>
  mode: 'steer' | 'queue'
}

export type ThreadComposerExposed = {
  hydrateDraft: (payload: ComposerDraftPayload) => void
  appendTextToDraft: (text: string) => void
  addFileAttachment: (path: string, label?: string) => void
  hasUnsavedDraft: () => boolean
}

const emit = defineEmits<{
  'draft-change': [payload: ComposerDraftPayload]
  submit: [payload: SubmitPayload]
  interrupt: []
  'open-side-conversation': []
  'update:selected-collaboration-mode': [mode: CollaborationModeKind]
  'update:selected-model': [modelId: string]
  'update:selected-reasoning-effort': [effort: ReasoningEffort | '']
  'update:selected-speed-mode': [mode: SpeedMode]
  'save-goal': [objective: string, tokenBudget: number | null]
  'pause-goal': []
  'resume-goal': []
  'reload-goal': []
  'clear-goal': []
  'steer-first-queued-message': []
}>()
const { t } = useUiLanguage()

type SelectedImage = {
  id: string
  name: string
  url: string
}

type FolderUploadGroup = {
  id: string
  name: string
  total: number
  processed: number
  filePaths: string[]
  isUploading: boolean
}

type AttachmentBatchStats = {
  total: number
  succeeded: number
  failed: number
}

const CONTEXT_WINDOW_BASELINE_TOKENS = 12000
const PASTED_TEXT_FILE_THRESHOLD = 2000
const PROMPT_OPTION_PREFIX = 'prompt:'

const draft = ref('')
const selectedImages = ref<SelectedImage[]>([])
const selectedSkills = ref<SkillItem[]>([])
const savedPrompts = ref<ComposerPromptInfo[]>([])
const fileAttachments = ref<FileAttachment[]>([])
const folderUploadGroups = ref<FolderUploadGroup[]>([])

const pendingAttachmentCount = ref(0)
const attachmentBatchStats = ref<AttachmentBatchStats | null>(null)
const isDragActive = ref(false)
const attachMenuRootRef = ref<HTMLElement | null>(null)
const configRootRef = ref<HTMLElement | null>(null)
const isConfigOpen = ref(false)
const photoLibraryInputRef = ref<HTMLInputElement | null>(null)
const cameraCaptureInputRef = ref<HTMLInputElement | null>(null)
const folderPickerInputRef = ref<HTMLInputElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)
const goalInputRef = ref<HTMLTextAreaElement | null>(null)
const { isMobile } = useMobile()
const isAttachMenuOpen = ref(false)
const isGoalPanelOpen = ref(false)
const isGoalEditing = ref(false)
const goalDraft = ref('')
const goalTokenBudgetDraft = ref<string | number>('')
const goalClockMs = ref(Date.now())
let goalClockTimer: ReturnType<typeof setInterval> | null = null
const mention = ref<ReturnType<typeof readComposerMention>>(null)
const mentionListRef = ref<HTMLElement | null>(null)
const fileMentionSuggestions = ref<ComposerFileSuggestion[]>([])
const highlightedIndex = ref(0)
const suggestions = computed<Array<ComposerFileSuggestion | SkillItem>>(() => {
  if (!mention.value?.skill) return fileMentionSuggestions.value
  const query = mention.value.query.toLowerCase()
  return (props.skills ?? []).filter(skill => skill.enabled !== false && (
    skill.name.toLowerCase().includes(query) || skill.displayName?.toLowerCase().includes(query)
  ))
})
const isComposerExpanded = ref(false)
const hasWrappedDraft = ref(false)
let composerOverflowMeasurementQueued = false
const draftGeneration = ref(0)
let fileMentionSearchToken = 0
let fileMentionDebounceTimer: ReturnType<typeof setTimeout> | null = null
let dragDepth = 0
let attachmentSessionToken = 0
const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)
const DRAFT_STORAGE_PREFIX = 'codex-web-local.thread-draft.v1.'
let lastActiveThreadId = ''

const reasoningLabels: Record<ReasoningEffort, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
}
const reasoningOptions = computed(() => {
  const supportedEfforts = props.supportedReasoningEfforts?.length
    ? props.supportedReasoningEfforts
    : DEFAULT_REASONING_EFFORTS
  return supportedEfforts.map((value) => ({ value, label: reasoningLabels[value] }))
})
function formatModelLabel(modelId: string): string {
  return modelId.trim().replace(/^gpt/i, 'GPT')
}

const modelOptions = computed(() => {
  const removable = new Set(props.removableModels)
  return props.models.map((modelId) => ({ value: modelId, label: formatModelLabel(modelId), removable: removable.has(modelId) }))
})

async function createModel(modelId: string): Promise<void> {
  await props.addModel?.(modelId, props.activeThreadId)
}

function removeModel(modelId: string): void {
  const ownerWindow = props.ownerDocument?.defaultView ?? window
  if (ownerWindow.confirm(`${t('Remove model')} "${modelId}"?`)) void props.deleteModel?.(modelId)
}
const isPlanModeSelected = computed(() => props.selectedCollaborationMode === 'plan')

const isPlanModeWaitingForModel = computed(() =>
  props.selectedCollaborationMode === 'plan' && props.selectedModel.trim().length === 0,
)

const selectedSkillPaths = computed(() => selectedSkills.value.map((s) => s.path))
const skillDropdownOptions = computed(() =>
  [
    ...(props.skills ?? []).map((s) => {
      const source = skillSourceBadge(s)
      return {
        value: s.path,
        label: s.name,
        description: s.description,
        badge: source.badge,
        badgeLabel: source.badgeLabel,
        badgeTone: source.badgeTone,
        removable: false,
      }
    }),
    ...savedPrompts.value.map((prompt) => ({
      value: promptOptionValue(prompt.path),
      label: prompt.name,
      description: prompt.description,
      badge: 'T',
      badgeLabel: 'Prompt',
      badgeTone: 'prompt' as const,
      removable: true,
    })),
  ],
)

const canSubmit = computed(() => {
  if (props.disabled) return false
  if (props.isUpdatingSpeedMode) return false
  if (!props.activeThreadId) return false
  if (isPlanModeWaitingForModel.value) return false
  if (pendingAttachmentCount.value > 0) return false
  return draft.value.trim().length > 0 || selectedImages.value.length > 0 || fileAttachments.value.length > 0
})
const hasUnsavedDraft = computed(() =>
  draft.value.trim().length > 0
  || selectedImages.value.length > 0
  || selectedSkills.value.length > 0
  || fileAttachments.value.length > 0
  || folderUploadGroups.value.length > 0,
)
const standaloneFileAttachments = computed(() => {
  const grouped = new Set<string>()
  for (const group of folderUploadGroups.value) {
    for (const path of group.filePaths) grouped.add(path)
  }
  return fileAttachments.value.filter((att) => !grouped.has(att.fsPath))
})
const isInteractionDisabled = computed(() => props.disabled || !props.activeThreadId)
const isComposerConfigDisabled = computed(() => props.disabled || !props.activeThreadId)
const isSpeedToggleDisabled = computed(() =>
  isInteractionDisabled.value || props.isUpdatingSpeedMode === true,
)
const speedModeDescription = computed(() => {
  if (props.isUpdatingSpeedMode) {
    return t('Saving speed setting...')
  }
  return props.selectedSpeedMode === 'fast'
    ? t('May generate faster. Credit usage varies by model.')
    : t('Default generation speed')
})
const goalAvailable = computed(() => (
  props.allowGoal !== false && Boolean(props.activeThreadId.trim()) && props.activeThreadId !== '__new-thread__'
))
const goalCanResume = computed(() => (
  props.goal?.status === 'paused' || props.goal?.status === 'blocked' || props.goal?.status === 'usageLimited'
))
const goalStatusLabel = computed(() => {
  const labels = {
    active: 'Active',
    paused: 'Paused',
    blocked: 'Stalled',
    usageLimited: 'Usage limited',
    budgetLimited: 'Limited by budget',
    complete: 'Complete',
  } as const
  return props.goal ? t(labels[props.goal.status]) : ''
})
const displayedGoalSeconds = computed(() => {
  const goal = props.goal
  if (!goal || goal.status !== 'active' || !props.isTurnInProgress) return goal?.timeUsedSeconds ?? 0
  const activeTurnStartedAtMs = props.goalActiveTurnStartedAtMs ?? 0
  if (activeTurnStartedAtMs <= 0) return goal.timeUsedSeconds
  const baselineMs = Math.max(props.goalObservedAtMs ?? 0, activeTurnStartedAtMs)
  return goal.timeUsedSeconds + Math.max(0, Math.floor((goalClockMs.value - baselineMs) / 1000))
})
const goalElapsedText = computed(() => formatGoalElapsedSeconds(displayedGoalSeconds.value))
const goalSummary = computed(() => {
  if (!goalAvailable.value) return t('Available after the chat is created')
  if (props.isGoalLoading) return t('Loading goal…')
  if (props.goalError && !props.goal) return t('Could not load goal')
  if (!props.goal) return t('Set a long-running objective')
  return `${props.goal.objective} · ${goalElapsedText.value}`
})
const inProgressMode = computed<'steer' | 'queue'>(() =>
  props.inProgressSubmitMode === 'steer' ? 'steer' : 'queue',
)
const activeInProgressMode = ref<'steer' | 'queue'>(inProgressMode.value)
const sideConversationButtonLabel = computed(() => {
  if (props.sideConversationOpen) return t('Side conversation is open')
  if (!props.sideConversationAvailable) return t('Send a message before opening side conversation')
  return t('Open side conversation')
})
const attachmentFeedbackText = computed(() => {
  const stats = attachmentBatchStats.value
  if (stats) {
    const completed = stats.succeeded + stats.failed
    const remaining = Math.max(0, stats.total - completed)
    if (remaining > 0) {
      if (stats.failed > 0) {
        return `${stats.failed} ${t('failed')}, ${t('attaching')} ${formatAttachmentFileCount(remaining)}...`
      }
      return remaining === 1 ? t('Attaching file...') : `${t('Attaching')} ${remaining} ${t('files...')}`
    }
    if (stats.failed > 0) {
      if (stats.succeeded > 0) {
        return `${stats.succeeded} ${t('attached')}, ${stats.failed} ${t('failed')}.`
      }
      return stats.failed === 1 ? t('Could not attach file.') : `${t('Could not attach')} ${stats.failed} ${t('files.')}`
    }
  }
  if (pendingAttachmentCount.value <= 0) return ''
  return pendingAttachmentCount.value === 1
    ? t('Attaching file...')
    : `${t('Attaching')} ${pendingAttachmentCount.value} ${t('files...')}`
})
const placeholderText = computed(() =>
  !props.activeThreadId
    ? t('Select a thread to send a message')
    : isPlanModeWaitingForModel.value
      ? t('Loading models for plan mode...')
      : t(isMobile.value ? 'Message…' : 'Type a message... (@ files, / skills)'),
)
const hasSubmitContent = computed(() =>
  draft.value.trim().length > 0 || selectedImages.value.length > 0 || fileAttachments.value.length > 0,
)
const hasExpandedComposerToggle = computed(() =>
  isComposerExpanded.value || hasWrappedDraft.value || draft.value.includes('\n'),
)
const quotaSummaryText = computed(() => buildQuotaSummaryText(props.codexQuota ?? null))
const quotaWeeklyRefreshText = computed(() => '')
const quotaTooltipText = computed(() => buildQuotaTooltipText(props.codexQuota ?? null))
const contextUsageView = computed(() => buildContextUsageView(props.threadTokenUsage ?? null))
const contextUsageSummaryText = computed(() => contextUsageView.value?.summaryText ?? '')
const contextUsageTooltipText = computed(() => contextUsageView.value?.tooltipText ?? '')
const contextUsageRemainingPercent = computed(() => contextUsageView.value?.percentRemaining ?? 0)
const contextUsageTone = computed(() => contextUsageView.value?.tone ?? 'healthy')
const cumulativeThreadTokenText = computed(() => {
  const totalTokens = props.threadTokenUsage?.total.totalTokens
  return typeof totalTokens === 'number' ? formatCompactTokenCount(totalTokens) : t('Awaiting data')
})
const cumulativeThreadTokenTitle = computed(() => {
  const totalTokens = props.threadTokenUsage?.total.totalTokens
  return typeof totalTokens === 'number'
    ? `${totalTokens.toLocaleString()} ${t('tokens')}`
    : t('Waiting for Codex thread/tokenUsage/updated events for this thread.')
})
const turnThroughputText = computed(() => {
  const throughput = props.turnThroughput
  if (!throughput) return ''
  const durationMs = throughput.durationMs ?? (throughput.startedAtMs > 0 ? Math.max(0, goalClockMs.value - throughput.startedAtMs) : 0)
  const tokens = throughput.outputTokens
  if (typeof tokens !== 'number' || tokens <= 0 || durationMs <= 0) {
    return throughput.durationMs === null ? t('Waiting for token data') : `${t('Worked for')} ${throughput.durationText}`
  }
  const rates: string[] = []
  if (typeof throughput.inputTokens === 'number' && throughput.inputTokens > 0 && typeof throughput.prefillDurationMs === 'number' && throughput.prefillDurationMs > 0) {
    rates.push(`${formatCompactTokenCount(throughput.inputTokens / (throughput.prefillDurationMs / 1000))} PF tps`)
  }
  const decodedTokens = tokens - (throughput.reasoningOutputTokens ?? 0) - throughput.decodeSegmentCount
  if (decodedTokens > 0 && throughput.decodeDurationMs > 0) {
    rates.push(`${formatCompactTokenCount(decodedTokens / (throughput.decodeDurationMs / 1000))} dec tps`)
  }
  rates.push(`${formatCompactTokenCount(tokens / (durationMs / 1000))} avg TPS`)
  return `${formatCompactTokenCount(tokens)} otks · ${rates.join(' · ')}`
})

function formatPlanType(planType: string | null | undefined): string {
  if (!planType || planType === 'unknown') return ''
  if (planType === 'edu') return 'Education'
  return `${planType.slice(0, 1).toUpperCase()}${planType.slice(1)}`
}

function formatWindowSpan(windowMinutes: number | null): string {
  if (typeof windowMinutes !== 'number' || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return ''
  if (windowMinutes % 1440 === 0) return `${windowMinutes / 1440}d`
  if (windowMinutes % 60 === 0) return `${windowMinutes / 60}h`
  return `${windowMinutes}m`
}

function formatResetTime(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  const resetMs = resetsAt * 1000
  const diffMs = resetMs - Date.now()
  if (diffMs <= 0) return 'resetting now'

  const totalMinutes = Math.round(diffMs / 60000)
  if (totalMinutes < 60) return `resets in ${Math.max(1, totalMinutes)}m`

  const totalHours = Math.round(totalMinutes / 60)
  if (totalHours < 48) return `resets in ${Math.max(1, totalHours)}h`

  const totalDays = Math.round(totalHours / 24)
  return `resets in ${Math.max(1, totalDays)}d`
}

function formatResetDate(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(resetsAt * 1000))
}

function formatResetDateCompact(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  const date = new Date(resetsAt * 1000)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function pickWeeklyQuotaWindow(quota: UiRateLimitSnapshot): UiRateLimitWindow | null {
  const windows = [quota.primary, quota.secondary].filter((window): window is UiRateLimitWindow => window !== null)
  const exactWeekly = windows.find((window) => window.windowMinutes === 7 * 24 * 60)
  if (exactWeekly) return exactWeekly

  const longerWindows = windows
    .filter((window) => typeof window.windowMinutes === 'number' && window.windowMinutes >= 7 * 24 * 60)
    .sort((first, second) => (first.windowMinutes ?? 0) - (second.windowMinutes ?? 0))

  if (longerWindows[0]) return longerWindows[0]
  return quota.secondary ?? null
}

function formatWindowSummary(window: UiRateLimitWindow): string {
  const remainingPercent = Math.max(0, Math.min(100, 100 - Math.round(window.usedPercent)))
  const span = formatWindowSpan(window.windowMinutes)
  return span ? `${remainingPercent}% / ${span}` : `${remainingPercent}%`
}

function buildQuotaSummaryText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''

  const segments: string[] = []
  const plan = formatPlanType(quota.planType)
  if (plan) segments.push(plan)
  if (quota.primary) segments.push(formatWindowSummary(quota.primary))
  if (quota.secondary) segments.push(formatWindowSummary(quota.secondary))

  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  const weeklyRefreshDate = formatResetDateCompact(weeklyWindow?.resetsAt ?? null)
  if (weeklyRefreshDate) {
    segments.push(weeklyRefreshDate)
  }

  if (segments.length === 0 && quota.credits?.unlimited) {
    segments.push('Unlimited credits')
  } else if (segments.length === 0 && quota.credits?.hasCredits && quota.credits.balance) {
    segments.push(`${quota.credits.balance} credits`)
  }

  return segments.join(' · ')
}

function buildQuotaTooltipText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''

  const lines: string[] = []
  const plan = formatPlanType(quota.planType)
  if (plan) {
    lines.push(`Plan: ${plan}`)
  }

  if (quota.primary) {
    const reset = formatResetTime(quota.primary.resetsAt)
    lines.push(`Primary window: ${formatWindowSummary(quota.primary)}${reset ? `, ${reset}` : ''}`)
  }

  if (quota.secondary) {
    const reset = formatResetTime(quota.secondary.resetsAt)
    lines.push(`Secondary window: ${formatWindowSummary(quota.secondary)}${reset ? `, ${reset}` : ''}`)
  }

  if (quota.credits?.unlimited) {
    lines.push('Credits: unlimited')
  } else if (quota.credits?.hasCredits && quota.credits.balance) {
    lines.push(`Credits: ${quota.credits.balance}`)
  }

  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  if (weeklyWindow) {
    const weeklyRefreshDate = formatResetDate(weeklyWindow.resetsAt)
    if (weeklyRefreshDate) {
      lines.push(`Weekly refresh: ${weeklyRefreshDate}`)
    }
  }

  return lines.join('\n')
}

function buildQuotaWeeklyRefreshText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''
  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  if (!weeklyWindow) return ''
  const weeklyRefreshDate = formatResetDate(weeklyWindow.resetsAt)
  return weeklyRefreshDate ? `Weekly refresh ${weeklyRefreshDate}` : ''
}

function formatCompactTokenCount(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const absValue = Math.abs(value)
  if (absValue >= 1_000_000) {
    const compact = absValue >= 10_000_000 ? (value / 1_000_000).toFixed(0) : (value / 1_000_000).toFixed(1)
    return `${compact.replace(/\.0$/, '')}M`
  }
  if (absValue >= 1_000) {
    const compact = absValue >= 100_000 ? (value / 1_000).toFixed(0) : (value / 1_000).toFixed(1)
    return `${compact.replace(/\.0$/, '')}k`
  }
  return String(Math.round(value))
}

function formatGoalElapsedSeconds(value: number): string {
  const seconds = Math.max(0, Math.floor(value))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    return `${days}d ${hours % 24}h ${remainingMinutes}m`
  }
  return remainingMinutes === 0 ? `${hours}h` : `${hours}h ${remainingMinutes}m`
}

function formatBreakdownSummary(breakdown: UiTokenUsageBreakdown): string {
  const nonCachedInput = Math.max(0, breakdown.inputTokens - breakdown.cachedInputTokens)
  const parts = [
    `${formatCompactTokenCount(breakdown.totalTokens)} total`,
    `${formatCompactTokenCount(nonCachedInput)} input`,
  ]
  if (breakdown.cachedInputTokens > 0) {
    parts.push(`${formatCompactTokenCount(breakdown.cachedInputTokens)} cached`)
  }
  if (breakdown.outputTokens > 0) {
    parts.push(`${formatCompactTokenCount(breakdown.outputTokens)} output`)
  }
  if (breakdown.reasoningOutputTokens > 0) {
    parts.push(`${formatCompactTokenCount(breakdown.reasoningOutputTokens)} reasoning`)
  }
  return parts.join(' · ')
}

function calculateContextPercentRemaining(tokensInContext: number, contextWindow: number): number {
  // Mirror official Codex normalization so the first prompt does not look artificially "used".
  if (!Number.isFinite(tokensInContext) || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return 0
  }
  if (contextWindow <= CONTEXT_WINDOW_BASELINE_TOKENS) {
    const remaining = Math.max(0, contextWindow - Math.max(0, tokensInContext))
    return Math.max(0, Math.min(100, Math.round((remaining / contextWindow) * 100)))
  }
  const effectiveWindow = contextWindow - CONTEXT_WINDOW_BASELINE_TOKENS
  const used = Math.max(0, tokensInContext - CONTEXT_WINDOW_BASELINE_TOKENS)
  const remaining = Math.max(0, effectiveWindow - used)
  return Math.max(0, Math.min(100, Math.round((remaining / effectiveWindow) * 100)))
}

function buildContextUsageView(
  usage: UiThreadTokenUsage | null,
): {
    summaryText: string
    tooltipText: string
    percentRemaining: number
    tone: 'healthy' | 'warning' | 'danger'
  } | null {
  if (!usage) return null

  const contextWindow = usage.modelContextWindow ?? null
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) return null

  const tokensInContext = Math.max(0, usage.last.totalTokens)
  const percentRemaining = calculateContextPercentRemaining(tokensInContext, contextWindow)
  const percentUsed = Math.max(0, Math.min(100, 100 - percentRemaining))
  const tone: 'healthy' | 'warning' | 'danger' = percentRemaining <= 15
    ? 'danger'
    : percentRemaining <= 35
      ? 'warning'
      : 'healthy'

  return {
    summaryText: `${percentRemaining}% · ${formatCompactTokenCount(tokensInContext)} / ${formatCompactTokenCount(contextWindow)}`,
    tooltipText: [
      `Context window: ${percentRemaining}% left (${percentUsed}% used)`,
      `In context: ${tokensInContext.toLocaleString()} / ${contextWindow.toLocaleString()} tokens`,
      `Last turn: ${formatBreakdownSummary(usage.last)}`,
      `Session total: ${formatBreakdownSummary(usage.total)}`,
    ].join('\n'),
    percentRemaining,
    tone,
  }
}

function onSubmit(mode: 'steer' | 'queue' = 'steer'): void {
  const text = draft.value.trim()
  if (!canSubmit.value) return
  emit('submit', {
    text,
    imageUrls: selectedImages.value.map((image) => image.url),
    fileAttachments: [...fileAttachments.value],
    skills: selectedSkills.value.map((s) => ({ name: s.name, path: s.path })),
    mode,
  })
  if (props.persistDraft !== false) clearPersistedDraftForThread(props.activeThreadId)
  clearDraftState()
  isComposerExpanded.value = false
  folderUploadGroups.value = []
  isAttachMenuOpen.value = false
  closeMention()
  if (isAndroid || isMobile.value) {
    inputRef.value?.blur()
    return
  }
  nextTick(() => inputRef.value?.focus())
}

function setActiveInProgressMode(mode: 'steer' | 'queue'): void {
  activeInProgressMode.value = mode
}

function replaceDraftState(payload: ComposerDraftPayload): void {
  draftGeneration.value += 1
  draft.value = payload.text
  selectedImages.value = payload.imageUrls.map((url, index) => ({
    id: `queued-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`,
    name: `Image ${index + 1}`,
    url,
  }))
  selectedSkills.value = payload.skills.map((skill) => (
    (props.skills ?? []).find((item) => item.path === skill.path)
    ?? { name: skill.name, displayName: undefined, description: '', path: skill.path }
  ))
  fileAttachments.value = payload.fileAttachments.map((attachment) => ({ ...attachment }))
  folderUploadGroups.value = []
  attachmentBatchStats.value = null
  pendingAttachmentCount.value = 0
  isAttachMenuOpen.value = false
  closeMention()
  attachmentSessionToken += 1
}

function clearDraftState(): void {
  replaceDraftState({
    text: '',
    imageUrls: [],
    fileAttachments: [],
    skills: [],
  })
  isComposerExpanded.value = false
}

function getDraftStorageKey(threadId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${threadId}`
}

function loadPersistedDraftForThread(threadId: string): ComposerDraftPayload | null {
  if (typeof window === 'undefined') return null
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return null
  try {
    const raw = window.localStorage.getItem(getDraftStorageKey(normalizedThreadId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ComposerDraftPayload> | string
    if (typeof parsed === 'string') {
      return {
        text: parsed,
        imageUrls: [],
        fileAttachments: [],
        skills: [],
      }
    }
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      imageUrls: Array.isArray(parsed.imageUrls)
        ? parsed.imageUrls.filter((url): url is string => typeof url === 'string')
        : [],
      fileAttachments: Array.isArray(parsed.fileAttachments)
        ? parsed.fileAttachments.filter((attachment): attachment is FileAttachment => (
          Boolean(attachment)
          && typeof attachment.label === 'string'
          && typeof attachment.path === 'string'
          && typeof attachment.fsPath === 'string'
        ))
        : [],
      skills: Array.isArray(parsed.skills)
        ? parsed.skills.filter((skill): skill is { name: string; path: string } => (
          Boolean(skill)
          && typeof skill.name === 'string'
          && typeof skill.path === 'string'
        ))
        : [],
    }
  } catch {
    return null
  }
}

function persistDraftForThread(threadId: string, payload: ComposerDraftPayload): void {
  if (typeof window === 'undefined') return
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return
  try {
    const hasContent = payload.text.trim().length > 0
      || payload.imageUrls.length > 0
      || payload.fileAttachments.length > 0
      || payload.skills.length > 0
    if (hasContent) {
      window.localStorage.setItem(getDraftStorageKey(normalizedThreadId), JSON.stringify(payload))
      return
    }
    window.localStorage.removeItem(getDraftStorageKey(normalizedThreadId))
  } catch {
    // Ignore localStorage failures (quota/private mode).
  }
}

function clearPersistedDraftForThread(threadId: string): void {
  persistDraftForThread(threadId, {
    text: '',
    imageUrls: [],
    fileAttachments: [],
    skills: [],
  })
}

function getCurrentDraftPayload(): ComposerDraftPayload {
  return {
    text: draft.value,
    imageUrls: selectedImages.value.map((image) => image.url),
    fileAttachments: fileAttachments.value.map((attachment) => ({ ...attachment })),
    skills: selectedSkills.value.map((skill) => ({ name: skill.name, path: skill.path })),
  }
}

function onInterrupt(): void {
  emit('interrupt')
}

function updateComposerOverflowState(): void {
  const input = inputRef.value
  if (!input) return
  if (!CSS.supports('field-sizing', 'content')) {
    input.style.height = ''
    if (!isComposerExpanded.value) input.style.height = `${input.scrollHeight}px`
  }
  if (isComposerExpanded.value) return
  // One line plus padding is 40–44px, two lines are 64px.
  hasWrappedDraft.value = draft.value.length > 0 && input.scrollHeight > 48
}

function queueComposerOverflowMeasurement(): void {
  if (composerOverflowMeasurementQueued) return
  composerOverflowMeasurementQueued = true
  void nextTick(() => {
    composerOverflowMeasurementQueued = false
    updateComposerOverflowState()
  })
}

function toggleComposerExpanded(): void {
  if (isInteractionDisabled.value) return
  isComposerExpanded.value = !isComposerExpanded.value
  queueComposerOverflowMeasurement()
  void nextTick(() => {
    const input = inputRef.value
    if (!input) return
    input.focus({ preventScroll: true })
    if (input.selectionStart === input.value.length) input.scrollTop = input.scrollHeight
  })
}

function onModelSelect(value: string): void {
  isConfigOpen.value = false
  emit('update:selected-model', value)
}

function toggleCollaborationMode(): void {
  emit('update:selected-collaboration-mode', isPlanModeSelected.value ? 'default' : 'plan')
}

function onReasoningEffortSelect(value: string): void {
  isConfigOpen.value = false
  emit('update:selected-reasoning-effort', value as ReasoningEffort)
}

function onToggleSpeedMode(): void {
  if (isSpeedToggleDisabled.value) return
  emit('update:selected-speed-mode', props.selectedSpeedMode === 'fast' ? 'standard' : 'fast')
}

function toggleAttachMenu(): void {
  if (isInteractionDisabled.value) return
  isAttachMenuOpen.value = !isAttachMenuOpen.value
}

function startGoalClock(): void {
  if (goalClockTimer || !props.isTurnInProgress) return
  goalClockMs.value = Date.now()
  goalClockTimer = setInterval(() => {
    goalClockMs.value = Date.now()
  }, 1000)
}

function stopGoalClock(): void {
  if (!goalClockTimer) return
  clearInterval(goalClockTimer)
  goalClockTimer = null
}

function toggleGoalPanel(): void {
  if (!goalAvailable.value || props.isGoalLoading) return
  isGoalPanelOpen.value = !isGoalPanelOpen.value
  if (isGoalPanelOpen.value && !props.goal) beginGoalEdit()
}

function beginGoalEdit(): void {
  goalDraft.value = props.goal?.objective ?? ''
  goalTokenBudgetDraft.value = props.goal?.tokenBudget?.toString() ?? ''
  isGoalEditing.value = true
  void nextTick(() => goalInputRef.value?.focus())
}

function cancelGoalEdit(): void {
  goalDraft.value = props.goal?.objective ?? ''
  goalTokenBudgetDraft.value = props.goal?.tokenBudget?.toString() ?? ''
  isGoalEditing.value = false
  if (!props.goal) isGoalPanelOpen.value = false
}

const parsedGoalTokenBudget = computed<number | null | undefined>(() => {
  const value = String(goalTokenBudgetDraft.value).trim()
  if (!value) return null
  const budget = Number(value)
  return Number.isSafeInteger(budget) && budget >= 0 ? budget : undefined
})

function submitGoal(): void {
  const objective = goalDraft.value.trim()
  const tokenBudget = parsedGoalTokenBudget.value
  if (!objective || tokenBudget === undefined || props.isGoalUpdating) return
  emit('save-goal', objective, tokenBudget)
}

function limitGoalDraft(): void {
  const characters = [...goalDraft.value]
  if (characters.length > 4000) goalDraft.value = characters.slice(0, 4000).join('')
}

function triggerPhotoLibrary(): void {
  photoLibraryInputRef.value?.click()
}

function triggerCameraCapture(): void {
  cameraCaptureInputRef.value?.click()
}

function triggerFolderPicker(): void {
  folderPickerInputRef.value?.click()
}

function removeImage(id: string): void {
  selectedImages.value = selectedImages.value.filter((image) => image.id !== id)
}

function removeSkill(path: string): void {
  selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
}

function openSkillMarkdown(skill: SkillItem): void {
  const markdownPath = skillMarkdownPath(skill.path)
  if (!markdownPath || typeof window === 'undefined') return
  window.open(`/codex-local-browse${encodeLocalPathForUrl(markdownPath)}`, '_blank', 'noopener,noreferrer')
}

function removeFileAttachment(fsPath: string): void {
  fileAttachments.value = fileAttachments.value.filter((a) => a.fsPath !== fsPath)
}

function removeFolderAttachment(groupId: string): void {
  const group = folderUploadGroups.value.find((item) => item.id === groupId)
  if (!group) return
  const toRemove = new Set(group.filePaths)
  fileAttachments.value = fileAttachments.value.filter((a) => !toRemove.has(a.fsPath))
  folderUploadGroups.value = folderUploadGroups.value.filter((item) => item.id !== groupId)
}

function getFolderUploadPercent(group: FolderUploadGroup): number {
  if (group.total <= 0) return 0
  return Math.round((group.processed / group.total) * 100)
}

function addFileAttachment(filePath: string, customLabel?: string): void {
  const normalized = filePath.replace(/\\/g, '/')
  if (fileAttachments.value.some((a) => a.fsPath === normalized)) return
  const parts = normalized.split('/').filter(Boolean)
  const label = customLabel?.trim() || parts[parts.length - 1] || normalized
  fileAttachments.value = [...fileAttachments.value, { label, path: normalized, fsPath: normalized }]
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true
  return /\.(png|jpe?g|gif|webp)$/i.test(file.name)
}

function normalizeSelectedFiles(files: FileList | File[] | null | undefined): File[] {
  if (!files) return []
  return Array.from(files)
}

function formatAttachmentFileCount(count: number): string {
  return count === 1 ? '1 file' : `${count} files`
}

function beginAttachmentWork(sessionToken: number): boolean {
  if (sessionToken !== attachmentSessionToken) return false
  pendingAttachmentCount.value += 1
  return true
}

function finishAttachmentWork(sessionToken: number): void {
  if (sessionToken !== attachmentSessionToken) return
  pendingAttachmentCount.value = Math.max(0, pendingAttachmentCount.value - 1)
}

function beginAttachmentBatch(total: number): void {
  if (total <= 0) return
  const current = attachmentBatchStats.value
  const completed = current ? current.succeeded + current.failed : 0
  if (!current || completed >= current.total) {
    attachmentBatchStats.value = { total, succeeded: 0, failed: 0 }
    return
  }
  attachmentBatchStats.value = {
    ...current,
    total: current.total + total,
  }
}

function recordAttachmentBatchResult(result: 'success' | 'failure'): void {
  const current = attachmentBatchStats.value
  if (!current) return
  attachmentBatchStats.value = {
    ...current,
    succeeded: current.succeeded + (result === 'success' ? 1 : 0),
    failed: current.failed + (result === 'failure' ? 1 : 0),
  }
}

function createAttachmentId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function createPastedImageName(file: File): string {
  const now = new Date()
  const timestamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('-')
  const ext = file.type.startsWith('image/')
    ? file.type.slice('image/'.length).replace(/[^a-z0-9]+/gi, '') || 'png'
    : 'png'
  return `pasted-image-${timestamp}.${ext}`
}

function createPastedTextFileName(): string {
  const now = new Date()
  const timestamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('-')
  return `pasted-text-${timestamp}.txt`
}

function ensureFileName(file: File): File {
  if (file.name.trim()) return file
  return new File([file], createPastedImageName(file), {
    type: file.type || 'image/png',
    lastModified: Date.now(),
  })
}

async function attachImageFile(file: File, sessionToken: number): Promise<void> {
  if (!beginAttachmentWork(sessionToken)) return
  try {
    const normalizedFile = ensureFileName(file)
    const serverPath = await uploadFile(normalizedFile)
    if (sessionToken !== attachmentSessionToken) return
    if (!serverPath) {
      recordAttachmentBatchResult('failure')
      return
    }
    selectedImages.value = [
      ...selectedImages.value,
      {
        id: createAttachmentId(),
        name: normalizedFile.name,
        url: `/codex-local-image?path=${encodeURIComponent(serverPath)}`,
      },
    ]
    recordAttachmentBatchResult('success')
  } catch {
    if (sessionToken === attachmentSessionToken) {
      recordAttachmentBatchResult('failure')
    }
  } finally {
    finishAttachmentWork(sessionToken)
  }
}

async function attachUploadedFile(file: File, sessionToken: number): Promise<void> {
  if (!beginAttachmentWork(sessionToken)) return
  try {
    const serverPath = await uploadFile(file)
    if (sessionToken !== attachmentSessionToken) return
    if (!serverPath) {
      recordAttachmentBatchResult('failure')
      return
    }
    addFileAttachment(serverPath)
    recordAttachmentBatchResult('success')
  } catch {
    if (sessionToken === attachmentSessionToken) {
      recordAttachmentBatchResult('failure')
    }
  } finally {
    finishAttachmentWork(sessionToken)
  }
}

function attachIncomingFiles(files: FileList | File[] | null | undefined): void {
  const normalizedFiles = normalizeSelectedFiles(files)
  if (normalizedFiles.length === 0) return
  beginAttachmentBatch(normalizedFiles.length)
  isAttachMenuOpen.value = false
  closeMention()
  const sessionToken = attachmentSessionToken
  for (const file of normalizedFiles) {
    if (isImageFile(file)) {
      void attachImageFile(file, sessionToken)
    } else {
      void attachUploadedFile(file, sessionToken)
    }
  }
}

function resetDragState(): void {
  dragDepth = 0
  isDragActive.value = false
}

function hasFilePayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false
  return Array.from(dataTransfer.types ?? []).includes('Files')
}

async function addFolderFiles(files: FileList | null): Promise<void> {
  if (!files || files.length === 0) return
  const generation = draftGeneration.value
  const rows = Array.from(files)
  const firstRelativePath = (rows[0] as File & { webkitRelativePath?: string }).webkitRelativePath || rows[0].name
  const folderName = firstRelativePath.split('/').filter(Boolean)[0] || 'Folder'
  const groupId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  folderUploadGroups.value = [
    ...folderUploadGroups.value,
    {
      id: groupId,
      name: folderName,
      total: rows.length,
      processed: 0,
      filePaths: [],
      isUploading: true,
    },
  ]

  const updateGroup = (updater: (group: FolderUploadGroup) => FolderUploadGroup): void => {
    if (generation !== draftGeneration.value) return
    folderUploadGroups.value = folderUploadGroups.value.map((group) => (
      group.id === groupId ? updater(group) : group
    ))
  }

  for (const file of rows) {
    try {
      const serverPath = await uploadFile(file)
      if (generation !== draftGeneration.value) return
      if (serverPath) {
        const relativePath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
        addFileAttachment(serverPath, relativePath)
        updateGroup((group) => ({
          ...group,
          processed: group.processed + 1,
          filePaths: [...group.filePaths, serverPath],
        }))
        continue
      }
      updateGroup((group) => ({ ...group, processed: group.processed + 1 }))
    } catch {
      updateGroup((group) => ({ ...group, processed: group.processed + 1 }))
    }
  }

  updateGroup((group) => ({ ...group, isUploading: false }))
}

function clearInputValue(inputRefEl: HTMLInputElement | null): void {
  if (inputRefEl) inputRefEl.value = ''
}

function onPhotoLibraryChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  attachIncomingFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

function onCameraCaptureChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  attachIncomingFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

function onFolderPickerChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  void addFolderFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

function onInputDragEnter(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  dragDepth += 1
  isDragActive.value = true
}

function onInputDragOver(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
  isDragActive.value = true
}

function onInputDragLeave(event: DragEvent): void {
  if (!isDragActive.value) return
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) {
    resetDragState()
  }
}

function onInputDrop(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  resetDragState()
  attachIncomingFiles(event.dataTransfer?.files ?? null)
}

function onWindowDragCleanup(): void {
  if (!isDragActive.value && dragDepth === 0) return
  resetDragState()
}

function onInputPaste(event: ClipboardEvent): void {
  if (isInteractionDisabled.value) return
  const plainText = event.clipboardData?.getData('text/plain') ?? ''
  if (plainText.length >= PASTED_TEXT_FILE_THRESHOLD) {
    event.preventDefault()
    const textFile = new File([plainText], createPastedTextFileName(), {
      type: 'text/plain',
      lastModified: Date.now(),
    })
    attachIncomingFiles([textFile])
    return
  }
  const items = Array.from(event.clipboardData?.items ?? [])
  if (items.length === 0) return
  const hasPlainText = plainText.length > 0
  const imageFiles = items
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
  if (imageFiles.length === 0) return
  if (!hasPlainText) {
    event.preventDefault()
  }
  attachIncomingFiles(imageFiles)
}

function onInputChange(event?: Event): void {
  queueComposerOverflowMeasurement()
  if (event && 'isComposing' in event && event.isComposing) return
  updateMention()
}

function onInputKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  const submitShortcut = readComposerSubmitShortcut(event, props.sendWithEnter)
  if (submitShortcut === 'steer') {
    event.preventDefault()
    const steerAction = resolveComposerSteerAction({
      canSubmit: canSubmit.value,
      hasUnsavedDraft: hasUnsavedDraft.value,
      hasPendingAttachments: pendingAttachmentCount.value > 0,
      interactionDisabled: isInteractionDisabled.value,
      hasQueue: props.hasQueueAbove,
    })
    if (steerAction === 'submit-draft') {
      onSubmit('steer')
    } else if (steerAction === 'steer-first-queued') {
      emit('steer-first-queued-message')
    }
    return
  }
  if (mention.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeMention()
      return
    }
    const size = suggestions.value.length
    if (size && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      highlightedIndex.value = (highlightedIndex.value + step + size) % size
      void nextTick(() => mentionListRef.value?.children[highlightedIndex.value]?.scrollIntoView({ block: 'nearest' }))
      return
    }
    if (!event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
      const selected = suggestions.value[highlightedIndex.value]
      if (selected) {
        event.preventDefault()
        applyMention(selected)
        return
      }
      if (!mention.value.skill) {
        event.preventDefault()
        closeMention()
        return
      }
    }
  }

  if (submitShortcut === 'default') {
    event.preventDefault()
    onSubmit(props.isTurnInProgress ? activeInProgressMode.value : 'steer')
    return
  }
}

function closeMention(): void {
  if (!mention.value) return
  mention.value = null
  highlightedIndex.value = 0
  fileMentionSuggestions.value = []
  if (fileMentionDebounceTimer) clearTimeout(fileMentionDebounceTimer)
}

function updateMention(): void {
  const input = inputRef.value
  const next = input && input.selectionStart === input.selectionEnd ? readComposerMention(draft.value, input.selectionStart) : null
  if (!next) return closeMention()
  if (mention.value?.end === next.end && mention.value.query === next.query && mention.value.skill === next.skill) return
  closeMention()
  mention.value = next
  if (!next.skill) queueFileMentionSearch()
  if (mentionListRef.value) mentionListRef.value.scrollTop = 0
}

function queueFileMentionSearch(): void {
  const current = mention.value
  const cwd = (props.cwd ?? '').trim()
  if (!current || current.skill) return
  if (fileMentionDebounceTimer) clearTimeout(fileMentionDebounceTimer)
  const token = ++fileMentionSearchToken
  if (!cwd) {
    fileMentionSuggestions.value = []
    return
  }
  fileMentionDebounceTimer = setTimeout(async () => {
    try {
      const rows = await searchComposerFiles(cwd, current.query, 20)
      if (mention.value === current && token === fileMentionSearchToken) fileMentionSuggestions.value = rows
    } catch {
      if (mention.value === current && token === fileMentionSearchToken) fileMentionSuggestions.value = []
    }
  }, 120)
}

function applyMention(item: ComposerFileSuggestion | SkillItem): void {
  const current = mention.value
  if (!current || isInteractionDisabled.value) return
  const { start, end, skill } = current
  const input = inputRef.value
  draft.value = draft.value.slice(0, start) + draft.value.slice(end)
  if (skill) onSkillDropdownToggle(item.path, true)
  else addFileAttachment(item.path)
  closeMention()
  void nextTick(() => {
    input?.focus()
    input?.setSelectionRange(start, start)
  })
}

function hydrateDraft(payload: ComposerDraftPayload): void {
  replaceDraftState(payload)
  void nextTick(() => {
    inputRef.value?.focus()
    updateComposerOverflowState()
  })
}

function appendTextToDraft(text: string): void {
  const nextText = text.trim()
  if (!nextText) return
  if (draft.value.trim().length > 0) {
    draft.value = `${draft.value.trimEnd()}\n${nextText}`
  } else {
    draft.value = nextText
  }
  nextTick(() => inputRef.value?.focus())
}

async function reloadPrompts(): Promise<void> {
  savedPrompts.value = await getComposerPrompts()
}

function promptOptionValue(path: string): string {
  return `${PROMPT_OPTION_PREFIX}${path}`
}

function promptPathFromOptionValue(value: string): string | null {
  return value.startsWith(PROMPT_OPTION_PREFIX) ? value.slice(PROMPT_OPTION_PREFIX.length) : null
}

async function onCreatePrompt(): Promise<void> {
  const name = window.prompt(t('Prompt name'))?.trim() ?? ''
  if (!name) return
  const content = window.prompt(t('Prompt content')) ?? ''
  if (!content.trim()) return
  const created = await createComposerPrompt(name, content)
  if (!created) return
  await reloadPrompts()
  appendTextToDraft(created.content)
}

async function onRemovePrompt(path: string): Promise<void> {
  const promptPath = promptPathFromOptionValue(path) ?? path
  const target = savedPrompts.value.find((prompt) => prompt.path === promptPath)
  const confirmed = window.confirm(target ? `${t('Remove prompt')} "${target.name}"?` : t('Remove prompt'))
  if (!confirmed) return
  const removed = await removeComposerPrompt(promptPath)
  if (!removed) return
  await reloadPrompts()
}

function onPromptDropdownToggle(path: string): void {
  const prompt = savedPrompts.value.find((entry) => entry.path === path)
  if (!prompt) return
  appendTextToDraft(prompt.content)
}

function getFileExtension(path: string): string {
  const base = getMentionFileName(path)
  const idx = base.lastIndexOf('.')
  if (idx <= 0) return ''
  return base.slice(idx + 1).toLowerCase()
}

function getMentionBadgeText(path: string): string {
  const ext = getFileExtension(path)
  if (ext === 'ts') return 'TS'
  if (ext === 'tsx') return 'TSX'
  if (ext === 'js') return 'JS'
  if (ext === 'jsx') return 'JSX'
  if (ext === 'json') return '{}'
  return ''
}

function getMentionBadgeClass(path: string): string {
  const ext = getFileExtension(path)
  if (ext.startsWith('ts')) return 'ts'
  if (ext.startsWith('js')) return 'js'
  if (ext === 'json') return 'json'
  return 'default'
}

function isMarkdownFile(path: string): boolean {
  const ext = getFileExtension(path)
  return ext === 'md' || ext === 'mdx'
}

function skillSourceBadge(skill: SkillItem): SkillSourceBadge {
  const path = skill.path.toLowerCase()
  if (path.includes('/plugins/cache/')) {
    return { badge: 'P', badgeLabel: 'Plugin', badgeTone: 'plugin' }
  }
  if (skill.scope === 'repo') {
    return { badge: 'R', badgeLabel: 'Repo', badgeTone: 'repo' }
  }
  if (skill.scope === 'system') {
    return { badge: 'S', badgeLabel: 'System', badgeTone: 'system' }
  }
  return { badge: 'U', badgeLabel: 'User', badgeTone: 'user' }
}

function onSkillDropdownToggle(path: string, checked: boolean): void {
  isConfigOpen.value = false
  const promptPath = promptPathFromOptionValue(path)
  if (promptPath) {
    onPromptDropdownToggle(promptPath)
    return
  }

  if (checked) {
    const skill = (props.skills ?? []).find((s) => s.path === path)
    if (skill && !selectedSkills.value.some((s) => s.path === path)) {
      selectedSkills.value = [...selectedSkills.value, skill]
    }
  } else {
    selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
  }
}

function onDocumentClick(event: MouseEvent): void {
  const target = event.target as Element | null
  if (!target) return
  if (mention.value && target !== inputRef.value && !mentionListRef.value?.contains(target)) closeMention()
  if (isAttachMenuOpen.value && !attachMenuRootRef.value?.contains(target)) isAttachMenuOpen.value = false
  // The skill search menu is teleported to the owner document.
  if (isConfigOpen.value && !configRootRef.value?.contains(target) && !target.closest('.search-dropdown-menu-wrap')) {
    isConfigOpen.value = false
  }
}

onMounted(() => {
  void reloadPrompts()
  queueComposerOverflowMeasurement()
})

defineExpose<ThreadComposerExposed>({
  hydrateDraft,
  appendTextToDraft,
  addFileAttachment,
  hasUnsavedDraft: () => hasUnsavedDraft.value,
})

onBeforeUnmount(() => {
  if (fileMentionDebounceTimer) {
    clearTimeout(fileMentionDebounceTimer)
  }
  stopGoalClock()
})

watch(() => props.ownerDocument ?? document, (owner, _previous, onCleanup) => {
  const ownerWindow = owner.defaultView
  owner.addEventListener('click', onDocumentClick, true)
  ownerWindow?.addEventListener('resize', queueComposerOverflowMeasurement)
  ownerWindow?.addEventListener('drop', onWindowDragCleanup)
  ownerWindow?.addEventListener('dragend', onWindowDragCleanup)
  ownerWindow?.addEventListener('blur', onWindowDragCleanup)
  onCleanup(() => {
    owner.removeEventListener('click', onDocumentClick, true)
    ownerWindow?.removeEventListener('resize', queueComposerOverflowMeasurement)
    ownerWindow?.removeEventListener('drop', onWindowDragCleanup)
    ownerWindow?.removeEventListener('dragend', onWindowDragCleanup)
    ownerWindow?.removeEventListener('blur', onWindowDragCleanup)
  })
}, { immediate: true })

watch(
  () => props.activeThreadId,
  (nextThreadId) => {
    if (lastActiveThreadId && props.persistDraft !== false) {
      persistDraftForThread(lastActiveThreadId, getCurrentDraftPayload())
    }
    clearDraftState()
    const restored = props.persistDraft === false ? props.initialDraft : loadPersistedDraftForThread(nextThreadId)
    if (restored) {
      replaceDraftState(restored)
      onInputChange()
    }
    lastActiveThreadId = nextThreadId.trim()
    isConfigOpen.value = false
    isGoalPanelOpen.value = false
    isGoalEditing.value = false
    goalDraft.value = ''
    goalTokenBudgetDraft.value = ''
  },
  { immediate: true },
)

watch([draft, selectedImages, fileAttachments, selectedSkills], () => {
  if (props.persistDraft === false && lastActiveThreadId) emit('draft-change', getCurrentDraftPayload())
  if (!lastActiveThreadId || props.persistDraft === false) return
  persistDraftForThread(lastActiveThreadId, getCurrentDraftPayload())
}, { deep: true })

watch(draft, queueComposerOverflowMeasurement)

watch(() => props.cwd, queueFileMentionSearch)

watch(
  inProgressMode,
  (nextMode) => {
    activeInProgressMode.value = nextMode
  },
)

watch(
  () => [props.goal, props.isTurnInProgress] as const,
  () => {
    goalClockMs.value = Date.now()
    stopGoalClock()
    startGoalClock()
    if (
      props.goal
      && isGoalEditing.value
      && props.goal.objective === goalDraft.value.trim()
      && props.goal.tokenBudget === parsedGoalTokenBudget.value
    ) {
      isGoalEditing.value = false
    }
  },
  { immediate: true },
)

watch(
  () => props.goal,
  (goal, previousGoal) => {
    if (!goal && previousGoal) {
      isGoalPanelOpen.value = false
      isGoalEditing.value = false
      goalDraft.value = ''
      goalTokenBudgetDraft.value = ''
    }
  },
)


</script>

<style scoped>
@reference "tailwindcss";

.thread-composer {
  @apply w-full max-w-[min(var(--chat-column-max,72rem),100%)] mx-auto;
}

.thread-composer-status-row {
  @apply relative flex min-w-0 items-center gap-2 px-2 pb-1 text-[11px] leading-4 text-zinc-500;
}

.thread-composer-metrics {
  @apply ml-auto min-w-0 flex-1 text-right;
}

.thread-composer-throughput {
  @apply block w-full truncate text-right tabular-nums;
}

.thread-composer-throughput-details {
  @apply absolute right-0 bottom-full z-50 hidden rounded-md border border-zinc-200 bg-white p-2 text-left text-zinc-600 shadow-md whitespace-normal break-words;
  width: max-content;
  max-width: min(30rem, 100%);
}

.thread-composer-metrics:hover .thread-composer-throughput-details,
.thread-composer-metrics:focus-within .thread-composer-throughput-details {
  display: block;
}

.thread-composer:has(.thread-composer-input-wrap--expanded) {
  @apply fixed inset-x-0 bottom-0 top-12 sm:top-14 z-50 flex max-w-none flex-col bg-white/95 p-3 sm:p-6;
}

.thread-composer-shell {
  @apply relative rounded-2xl border border-zinc-200 bg-white p-2 sm:p-3 transition-colors focus-within:border-zinc-400;
}

.thread-composer:has(.thread-composer-input-wrap--expanded) .thread-composer-shell {
  @apply mx-auto flex min-h-0 w-full max-w-[min(var(--chat-column-max,72rem),100%)] flex-1 flex-col shadow-2xl;
}

.thread-composer-shell:has(.thread-composer-input-wrap--expanded) > :is(.thread-composer-attachments, .thread-composer-folder-chips, .thread-composer-file-chips, .thread-composer-skill-chips) {
  @apply max-h-[16%] overflow-y-auto;
}

.thread-composer-shell--drag-active {
  @apply border-zinc-900 shadow-md;
}

.thread-composer-shell--no-top-radius {
  @apply rounded-t-none border-t-0;
}

.thread-composer-attachments {
  @apply mb-2 flex flex-wrap gap-2;
}

.thread-composer-attachment {
  @apply relative h-14 w-14 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50;
}

.thread-composer-attachment-image {
  @apply h-full w-full object-cover;
}

.thread-composer-attachment-remove {
  @apply absolute right-0.5 top-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-black/70 text-xs leading-none text-white;
}

.thread-composer-file-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-folder-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-folder-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800;
}

.thread-composer-folder-chip-icon {
  @apply h-3.5 w-3.5 text-amber-600 shrink-0;
}

.thread-composer-folder-chip-name {
  @apply truncate max-w-40 font-medium;
}

.thread-composer-folder-chip-meta {
  @apply text-amber-700/90;
}

.thread-composer-folder-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-amber-600 transition hover:bg-amber-200 hover:text-amber-800 text-xs leading-none p-0;
}

.thread-composer-file-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-xs text-zinc-700;
}

.thread-composer-file-chip-icon {
  @apply h-3.5 w-3.5 text-zinc-400 shrink-0;
}

.thread-composer-file-chip-name {
  @apply truncate max-w-40 font-mono;
}

.thread-composer-file-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-zinc-400 transition hover:bg-zinc-200 hover:text-zinc-700 text-xs leading-none p-0;
}

.thread-composer-skill-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-skill-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700;
}

.thread-composer-skill-chip-name {
  @apply min-w-0 max-w-[12rem] truncate border-0 bg-transparent p-0 text-left font-medium text-inherit underline-offset-2 transition hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500;
}

.thread-composer-skill-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-emerald-500 transition hover:bg-emerald-200 hover:text-emerald-700 text-xs leading-none p-0;
}

.thread-composer-rate-limit {
  @apply mb-1.5 px-1 text-[11px] leading-5 text-zinc-500;
}

.thread-composer-rate-limit-row {
  @apply flex min-w-0 items-center gap-x-1.5 gap-y-1;
}

.thread-composer-rate-limit-value {
  @apply min-w-0 flex-1 truncate;
}

.thread-composer-context-usage-inline {
  --context-usage-accent: rgb(34 197 94);
  @apply ml-auto inline-flex min-w-0 max-w-[56%] items-center gap-2 text-right;
}

.thread-composer-context-usage-inline.is-warning {
  --context-usage-accent: rgb(245 158 11);
}

.thread-composer-context-usage-inline.is-danger {
  --context-usage-accent: rgb(239 68 68);
}

.thread-composer-context-usage-inline-value {
  @apply min-w-0 truncate font-medium tabular-nums;
  color: var(--context-usage-accent);
}

.thread-composer-context-usage-inline-bar {
  @apply block h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-zinc-200/80;
}

.thread-composer-context-usage-inline-bar-fill {
  @apply block h-full rounded-full transition-[width] duration-200 ease-out;
  background: var(--context-usage-accent);
}

.thread-composer-input-wrap {
  @apply relative;
}

.thread-composer-input-wrap--expanded {
  @apply min-h-0 flex-1;
}

.thread-composer-input-wrap--drag-active {
  @apply rounded-xl bg-zinc-50;
}

.thread-composer-drop-overlay {
  @apply pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-xl border border-dashed border-zinc-900 bg-white/90;
}

.thread-composer-drop-overlay-copy {
  @apply rounded-full bg-zinc-900 px-3 py-1 text-xs font-medium text-white shadow-sm;
}

.thread-composer-file-mentions {
  @apply absolute left-0 right-0 bottom-[calc(100%+8px)] z-40 max-h-52 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-1 shadow-lg;
}

.thread-composer-input-wrap--expanded .thread-composer-file-mentions {
  @apply bottom-0 max-h-[45%];
}

.thread-composer-file-mention-row {
  @apply flex w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1.5 text-left text-xs text-zinc-700 transition hover:bg-zinc-100;
}

.thread-composer-file-mention-row.is-active {
  @apply bg-zinc-100;
}

.thread-composer-file-mention-icon-badge {
  @apply inline-flex h-5 min-w-5 items-center justify-center rounded px-1 text-[9px] font-semibold leading-none;
}

.thread-composer-file-mention-icon-badge.is-ts {
  @apply bg-zinc-700 text-white;
}

.thread-composer-file-mention-icon-badge.is-js {
  @apply bg-zinc-600 text-white;
}

.thread-composer-file-mention-icon-badge.is-json {
  @apply bg-zinc-600 text-white;
}

.thread-composer-file-mention-icon-markdown {
  @apply inline-flex h-5 min-w-5 items-center justify-center text-sm leading-none text-zinc-700;
}

.thread-composer-file-mention-icon-file {
  @apply h-4 w-4 text-zinc-600;
}

.thread-composer-file-mention-text {
  @apply min-w-0 flex items-baseline gap-2;
}

.thread-composer-file-mention-name {
  @apply truncate text-zinc-900;
}

.thread-composer-file-mention-dir {
  @apply truncate text-zinc-400;
}

.thread-composer-file-mention-empty {
  @apply px-2 py-1.5 text-xs text-zinc-500;
}

.thread-composer-input {
  @apply block w-full min-w-0 min-h-10 sm:min-h-11 max-h-40 rounded-xl border-0 bg-transparent px-1 py-2 text-sm leading-6 text-zinc-900 outline-none resize-none overflow-y-auto;
  field-sizing: content;
}

.thread-composer-input-wrap--expanded .thread-composer-input {
  @apply h-full min-h-0 max-h-none text-base leading-6;
  field-sizing: fixed;
}

.thread-composer-input:focus {
  @apply ring-0;
}

.thread-composer-input:disabled {
  @apply bg-zinc-100 text-zinc-500 cursor-not-allowed;
}

.thread-composer-expand {
  @apply absolute -right-0.5 top-0.5 inline-flex size-9 items-center justify-center rounded-full border-0 bg-transparent text-zinc-600 transition-colors active:bg-zinc-100 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:text-zinc-400;
}

.thread-composer-skill-chips:has(+ .thread-composer-input-wrap .thread-composer-expand) {
  @apply mb-0 min-h-9 items-center pr-10;
}

.thread-composer-skill-chips + .thread-composer-input-wrap .thread-composer-expand {
  top: -2.25rem;
}

.thread-composer-controls {
  @apply relative mt-2 flex items-center gap-2 overflow-visible pb-px;
}

.thread-composer-settings {
  @apply flex min-w-0;
}

.thread-composer-config-trigger {
  @apply inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded-2xl bg-zinc-100 px-2.5 py-1 text-[13px] leading-4 text-zinc-700 hover:bg-zinc-200;
}

.thread-composer-config.thread-composer-attach-menu {
  @apply flex max-w-full flex-col;
  bottom: calc(100% + 0.5rem);
}

.thread-composer-config :deep(.composer-dropdown-trigger),
.thread-composer-config :deep(.search-dropdown-trigger) {
  @apply min-h-11 w-full rounded-lg px-3;
}

.thread-composer-config :deep(.composer-dropdown-value),
.thread-composer-config :deep(.search-dropdown-value) {
  @apply whitespace-normal text-right;
  overflow-wrap: anywhere;
}

.thread-composer-attach {
  @apply relative flex shrink-0;
}

.thread-composer-attach-trigger {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-none border-0 bg-transparent pb-px text-xl leading-tight text-zinc-700 transition hover:text-zinc-900 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-menu {
  @apply absolute bottom-11 left-0 z-20 w-72 max-w-[calc(100vw-1rem)] rounded-xl border border-zinc-200 bg-white p-1 shadow-lg;
}

.thread-composer-attach-item {
  @apply block w-full rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm text-zinc-800 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-separator {
  @apply my-1 h-px bg-zinc-100;
}

.thread-composer-attach-mode {
  @apply px-3 py-2 flex items-center justify-between gap-2;
}

.thread-composer-attach-mode-label {
  @apply text-sm text-zinc-800;
}

.thread-composer-attach-mode-buttons {
  @apply inline-flex items-center rounded-full border border-zinc-200 bg-white p-0.5;
}

.thread-composer-attach-mode-button {
  @apply rounded-full border-0 bg-transparent px-2 py-1 text-xs text-zinc-600 transition hover:text-zinc-800 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-mode-button.is-active {
  @apply bg-zinc-900 text-white hover:text-white;
}

.thread-composer-attach-setting {
  @apply flex w-full items-center justify-between gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-setting-copy {
  @apply min-w-0 flex flex-col;
}

.thread-composer-attach-setting-label {
  @apply text-sm text-zinc-800;
}

.thread-composer-attach-setting-description {
  @apply mt-0.5 max-w-52 truncate text-xs text-zinc-500;
}

.thread-composer-token-usage {
  @apply flex min-w-0 items-center justify-between gap-3 px-3 py-2;
}

.thread-composer-token-usage-value {
  @apply shrink-0 text-sm font-medium tabular-nums text-zinc-700;
}

.thread-composer-goal-status {
  @apply shrink-0 text-xs text-emerald-700;
}

.thread-composer-goal-status[data-status='paused'],
.thread-composer-goal-status[data-status='blocked'],
.thread-composer-goal-status[data-status='usageLimited'] {
  @apply text-amber-700;
}

.thread-composer-goal-status[data-status='budgetLimited'],
.thread-composer-goal-status[data-status='complete'] {
  @apply text-zinc-500;
}

.thread-composer-goal-panel {
  @apply mx-2 mb-2 border-t border-zinc-200 px-1 pt-2;
}

.thread-composer-goal-input {
  @apply min-h-20 w-full resize-y rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900 outline-none focus:border-zinc-500 disabled:cursor-not-allowed disabled:bg-zinc-100;
}

.thread-composer-goal-budget-field {
  @apply mt-2 flex items-center justify-between gap-3 text-xs text-zinc-500;
}

.thread-composer-goal-budget-input {
  @apply min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-900 outline-none focus:border-zinc-500 disabled:cursor-not-allowed disabled:bg-zinc-100;
}

.thread-composer-goal-objective {
  @apply m-0 max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-sm text-zinc-800;
}

.thread-composer-goal-usage {
  @apply my-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs;
}

.thread-composer-goal-usage div {
  @apply flex min-w-0 items-center justify-between gap-2;
}

.thread-composer-goal-usage dt {
  @apply text-zinc-500;
}

.thread-composer-goal-usage dd {
  @apply m-0 truncate text-zinc-800;
}

.thread-composer-goal-actions {
  @apply mt-2 flex flex-wrap gap-1.5;
}

.thread-composer-goal-action {
  @apply rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-goal-action.is-primary {
  @apply border-zinc-900 bg-zinc-900 text-white hover:bg-black;
}

.thread-composer-goal-action.is-danger {
  @apply ml-auto text-red-600;
}

.thread-composer-goal-error {
  @apply mt-2 break-words text-xs text-red-600;
}

.thread-composer-attach-switch {
  @apply relative h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors;
}

.thread-composer-attach-switch::after {
  content: '';
  @apply absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform shadow-sm;
}

.thread-composer-attach-switch.is-on {
  @apply bg-emerald-600;
}

.thread-composer-attach-switch.is-on::after {
  transform: translateX(16px);
}

.thread-composer-attach-switch.is-busy {
  @apply opacity-70;
}

.thread-composer-attach-switch.is-disabled {
  @apply opacity-50;
}

.thread-composer-control {
  @apply shrink-1 min-w-0;
}

.thread-composer-actions {
  @apply ml-auto flex shrink-0 items-center gap-2;
}

.thread-composer-side {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-blue-50 text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-side--active {
  @apply bg-blue-100 disabled:text-blue-700;
}

.thread-composer-side-icon {
  @apply h-5 w-5;
}

.thread-composer-submit {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-zinc-900 text-white transition hover:bg-black disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500;
}

.thread-composer-submit--queue {
  @apply bg-amber-600 hover:bg-amber-700;
}

.thread-composer-submit-icon {
  @apply h-5 w-5;
}

.thread-composer-stop {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-zinc-900 text-white transition hover:bg-black disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500;
}

.thread-composer-stop-icon {
  @apply h-5 w-5;
}

.thread-composer-stop-spinner {
  @apply h-5 w-5 rounded-full border-2 border-current border-t-transparent animate-spin;
}

@media (max-width: 767px) {
  .thread-composer-controls { @apply mt-1 gap-1.5; }
  .thread-composer-attach-trigger { @apply size-8 text-lg; }
  .thread-composer-side, .thread-composer-submit, .thread-composer-stop { @apply size-8; }
  .thread-composer-side-icon, .thread-composer-submit-icon,
  .thread-composer-stop-icon, .thread-composer-stop-spinner { @apply size-[18px]; }
}

.thread-composer-shell--compact .thread-composer-input {
  @apply px-1.5;
  max-height: min(8rem, var(--visual-viewport-height, 100dvh) * 0.32);
}

.thread-composer-shell--compact .thread-composer-file-mentions {
  max-height: min(13rem, var(--visual-viewport-height, 100dvh) * 0.4);
}

.thread-composer-input-wrap .thread-composer-input--with-toggle {
  @apply pr-10;
}

.thread-composer-hidden-input {
  @apply hidden;
}
</style>
