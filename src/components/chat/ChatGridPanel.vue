<template>
  <div class="grid-panel" v-bind="$attrs">
    <!-- ── Shared ChatHeader ── -->
    <ChatHeader
      :chatId="chatId"
      :isGridView="true"
      :compactAgents="true"
      @open-chat-settings="$emit('open-chat-settings', chatId)"
      @open-body-viewer="(id, type, name) => $emit('open-body-viewer', id, type, name)"
      @remove-group-agent="(cId, pid) => $emit('remove-group-agent', cId, pid)"
      @start-call="cId => $emit('start-call', cId)"
    >
      <template #actions>
        <!-- Mode dropdown (chat ↔ professional) — icon-only, matches other grid btns -->
        <div v-if="showModeChip" class="gp-mode-dd-wrap" ref="modeDropdownWrapEl">
          <button
            class="gp-mode-dd-btn"
            :class="{ 'gp-mode-dd-flash': flashMode }"
            :style="flashMode ? { '--flash-rgb': flashRgb } : null"
            v-tooltip="isProductivity ? t('chats.modeProductivity') : t('chats.modeChat')"
            :aria-label="isProductivity ? t('chats.modeProductivity') : t('chats.modeChat')"
            :aria-haspopup="true"
            :aria-expanded="modeDropdownOpen ? 'true' : 'false'"
            @click.stop="modeDropdownOpen = !modeDropdownOpen"
          >
            <svg v-if="isProductivity" style="width:14px;height:14px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
            <svg v-else style="width:14px;height:14px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          </button>
          <div v-if="modeDropdownOpen" class="gp-mode-dd-menu" role="menu">
            <button class="gp-mode-dd-item" :class="{ active: isProductivity }" role="menuitem" @click.stop="selectMode('productivity')">
              <div class="gp-mode-dd-item-head">
                <svg style="width:12px;height:12px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
                <span class="gp-mode-dd-item-title">{{ t('chats.modeProductivity') }}</span>
                <svg v-if="isProductivity" class="gp-mode-dd-check" style="width:12px;height:12px;flex-shrink:0;margin-left:auto;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
              </div>
              <div class="gp-mode-dd-item-desc">{{ t('chats.modeProductivityDesc') }}</div>
            </button>
            <button class="gp-mode-dd-item" :class="{ active: !isProductivity }" role="menuitem" @click.stop="selectMode('chat')">
              <div class="gp-mode-dd-item-head">
                <svg style="width:12px;height:12px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                <span class="gp-mode-dd-item-title">{{ t('chats.modeChat') }}</span>
                <svg v-if="!isProductivity" class="gp-mode-dd-check" style="width:12px;height:12px;flex-shrink:0;margin-left:auto;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
              </div>
              <div class="gp-mode-dd-item-desc">{{ t('chats.modeChatDesc') }}</div>
            </button>
          </div>
        </div>
        <!-- Call -->
        <button class="gp-maximize-btn" @click.stop="$emit('start-call', chatId)" v-tooltip="t('chats.voiceCall')">
          <svg style="width:14px;height:14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
          </svg>
        </button>
        <!-- Swap -->
        <div class="gp-swap-wrap" ref="swapWrapEl">
          <button ref="swapBtnEl" class="gp-swap-btn" :class="{ active: showSwapMenu }" @click.stop="toggleSwapMenu" v-tooltip="t('chats.switchToAnotherChat')">
            <svg style="width:14px;height:14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
              <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
            </svg>
          </button>
        </div>
        <!-- Maximize (black gradient style) -->
        <button class="gp-maximize-btn" @click.stop="$emit('maximize')" v-tooltip="t('chats.openInSingleView')">
          <svg style="width:14px;height:14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/>
            <line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>
          </svg>
        </button>
      </template>
    </ChatHeader>

    <!-- ── Shared ChatWindow (messages + input) ── -->
    <ChatWindow
      :chatId="chatId"
      :showQuote="true"
      :showDelete="true"
      @send="onSend"
      @send-with-attachments="onSendWithAttachments"
      @stop="stopChat"
      @delete-message="deleteMessage"
      @open-chat-settings="$emit('open-chat-settings', chatId)"
    >
      <template #input>
        <div class="gp-input-area">
          <div v-if="isGroupChat || groupActivityState.visible" class="gp-status-row">
            <template v-if="isGroupChat">
              <button
                class="gp-audience-chip"
                :class="{ active: groupAudienceMode === 'auto' }"
                :title="t('chats.audienceAutoHint')"
                @click="setAudienceMode('auto')"
              >
                {{ t('chats.audienceAuto') }}
              </button>
              <button
                class="gp-audience-chip"
                :class="{ active: groupAudienceMode === 'all' }"
                :title="t('chats.audienceAllHint')"
                @click="setAudienceMode('all')"
              >
                {{ t('chats.audienceAll') }}
              </button>
            </template>
            <div
              v-if="groupActivityState.visible"
              class="gp-activity-bar"
              :class="`gp-activity-bar--${groupActivityState.tone}`"
            >
              <span class="gp-activity-pulse"></span>
              <span class="gp-activity-text">{{ groupActivityState.text }}</span>
            </div>
          </div>
          <!-- Attachment preview strip -->
          <div v-if="gpAttachments.length > 0" class="gp-attach-strip">
            <template v-for="att in gpAttachments" :key="att.id">
              <!-- Image thumbnail -->
              <div
                v-if="att.type === 'image' && att.preview"
                class="gp-att-img-wrap"
              >
                <img :src="att.preview" :alt="att.name" class="gp-att-img" />
                <button @click="removeGpAttachment(att.id)" class="gp-att-remove" :aria-label="t('chats.removeImage')">
                  <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
              <!-- File chip -->
              <div v-else class="gp-att-chip" :style="att.type === 'error' ? 'background:#FEE2E2;color:#991B1B;border-color:#FCA5A5;' : ''">
                <svg v-if="att.type === 'image'" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                <svg v-else-if="att.type === 'folder'" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                <svg v-else-if="att.type === 'error'" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
                <svg v-else class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                <span class="gp-att-name">{{ att.name }}</span>
                <button @click="removeGpAttachment(att.id)" class="gp-att-chip-remove" :aria-label="t('chats.removeAttachment')">
                  <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
            </template>
          </div>

          <!-- Input box row -->
          <div class="gp-input-box" :class="{ focused: gpInputFocused }">
            <!-- Attach button -->
            <button
              @click="pickGpFiles"
              :disabled="isRunning"
              class="gp-icon-btn"
              :aria-label="t('chats.attachFiles')"
              :title="t('chats.attachFiles')"
            >
              <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
              </svg>
            </button>

            <ChatMentionInput
              ref="mentionInputRef"
              v-model="gpInputText"
              :agentIds="chatAgentIds"
              :isGroupChat="isGroupChat"
              :isRunning="isRunning"
              :compact="true"
              @send="onMentionSend"
              @escape="interrupt(props.chatId)"
              @focus="gpInputFocused = true"
              @blur="gpInputFocused = false"
              @attach="atts => gpAttachments.push(...atts)"
            />

            <!-- Stop button -->
            <template v-if="isRunning">
              <button
                @click="stopChat"
                class="gp-icon-btn gp-stop-btn"
                :aria-label="t('chats.stopAndClear')"
                :title="t('chats.stopAndClear')"
              >
                <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
              </button>
            </template>

            <!-- Send button -->
            <button
              @click="onMentionSend(gpInputText)"
              :disabled="!gpInputText.trim() && gpAttachments.length === 0"
              class="gp-icon-btn gp-send-btn"
              :class="{ active: gpInputText.trim() || gpAttachments.length > 0 }"
              :aria-label="t('chats.sendMessage')"
              :title="isRunning ? t('chats.sendQueued') : t('chats.sendMessage')"
            >
              <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                <line x1="22" y1="2" x2="11" y2="13"/>
                <polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            </button>
          </div>

          <!-- Hint bar -->
          <div class="gp-hint-bar">
            <div class="gp-hint-left">
              <span v-if="gpAttachments.length > 0" class="gp-att-count">{{ t('chats.gridFilesAttached', { count: gpAttachments.length }) }}</span>
            </div>
            <span class="gp-hint-right">{{ t('chats.gridSendHint') }}</span>
          </div>
          <!-- Per-tile permission + Anthropic effort selectors -->
          <div class="gp-perm-row">
            <div v-if="gpRuntimeMix !== 'all'" class="gp-perm-cell" v-tooltip="gpRuntimeMix === 'mixed' ? t('external.mixedPermissionNote') : ''">
              <label class="gp-perm-label">{{ t('chats.permissionMode') }}:</label>
              <select
                :value="gpPermissionMode"
                @change="(e) => setGpPermissionMode(e.target.value)"
                class="permission-mode-select"
                :class="'pms-' + gpPermissionMode"
              >
                <option value="inherit">{{ t('chats.inherit') }}</option>
                <option value="chat_only">{{ t('chats.chatOnly') }}</option>
                <option value="all_permissions">{{ t('chats.allPermissions') }}</option>
              </select>
            </div>
            <div v-if="gpHasAnthropicAgent" class="gp-perm-cell">
              <label class="gp-perm-label">{{ t('chats.anthropicEffort') }}:</label>
              <select
                v-model="gpEffort"
                class="permission-mode-select"
                :class="'pms-effort-' + gpEffort"
              >
                <option v-for="tier in GP_EFFORT_TIERS" :key="tier.id" :value="tier.id">
                  {{ t('effortTier.' + tier.id) }} · {{ tier.tokens }}
                </option>
              </select>
            </div>
          </div>
        </div>
      </template>
    </ChatWindow>
  </div>

  <!-- Teleported swap dropdown (escapes grid cell overflow:hidden) -->
  <Teleport to="body">
    <div v-if="showSwapMenu" class="gp-swap-dropdown" :style="swapDropdownStyle" @click.stop>
      <div class="gp-swap-header">
        <div class="gp-swap-header-icon">
          <svg style="width:14px;height:14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
            <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
          </svg>
        </div>
        <span>{{ t('chats.gridSwitchChat') }}</span>
      </div>
      <div class="gp-swap-search-wrap">
        <svg style="width:14px;height:14px;color:#6B7280;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
        <input v-model="swapSearch" type="text" :placeholder="t('chats.gridSearchChats')" class="gp-swap-search" ref="swapSearchEl" />
      </div>
      <div class="gp-swap-list">
        <template v-if="swapTree.length > 0">
          <template v-for="node in swapTree" :key="node.type === 'folder' ? 'f-' + node.id : node.id">
            <!-- Folder row -->
            <template v-if="node.type === 'folder'">
              <button class="gp-swap-folder" @click.stop="toggleSwapFolder(node.id)">
                <svg style="width:12px;height:12px;flex-shrink:0;transition:transform 0.15s;" :style="collapsedFolders.has(node.id) ? '' : 'transform:rotate(90deg)'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
                <svg style="width:13px;height:13px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                <span class="gp-swap-folder-name">{{ node.name }}</span>
                <span class="gp-swap-folder-count">{{ node.children.length }}</span>
              </button>
              <template v-if="!collapsedFolders.has(node.id)">
                <button v-for="c in node.children" :key="c.id" class="gp-swap-item gp-swap-item-indent" @click="doSwap(c.id)">
                  <svg style="width:13px;height:13px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                  <span class="gp-swap-item-title">{{ c.title || t('chats.gridUntitled') }}</span>
                  <span class="gp-swap-item-meta">{{ t('chats.gridMsgs', { count: c.messages?.length ?? '?' }) }}</span>
                </button>
              </template>
            </template>
            <!-- Root chat row -->
            <button v-else class="gp-swap-item" @click="doSwap(node.id)">
              <svg style="width:13px;height:13px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              <span class="gp-swap-item-title">{{ node.title || t('chats.gridUntitled') }}</span>
              <span class="gp-swap-item-meta">{{ t('chats.gridMsgs', { count: node.messages?.length ?? '?' }) }}</span>
            </button>
          </template>
        </template>
        <div v-else class="gp-swap-empty">{{ t('chats.gridNoOtherChats') }}</div>
      </div>
    </div>
  </Teleport>

  <!-- First-switch professional mode confirm modal (per grid cell) -->
  <ConfirmProductivityModal
    v-if="showProductivityConfirm"
    @confirm="confirmProductivitySwitch"
    @cancel="showProductivityConfirm = false"
  />
</template>

<script setup>
defineOptions({ inheritAttrs: false })
import { runtimeMix, chatHasExternalAgent } from '../../utils/externalAgents'
import { ref, reactive, computed, watch, nextTick, onMounted, onUnmounted, inject } from 'vue'
import { useChatsStore } from '../../stores/chats'
import { useConfigStore } from '../../stores/config'
import { useAgentsStore } from '../../stores/agents'
import { useSkillsStore } from '../../stores/skills'
import { useMcpStore } from '../../stores/mcp'
import { useToolsStore } from '../../stores/tools'
import { useKnowledgeStore } from '../../stores/knowledge'
import { v4 as uuidv4 } from 'uuid'
import ChatHeader from './ChatHeader.vue'
import ChatWindow from './ChatWindow.vue'
import ChatMentionInput from './ChatMentionInput.vue'
import ConfirmProductivityModal from './ConfirmProductivityModal.vue'
import { parseMentions } from '../../utils/mentions'
import { useI18n } from '../../i18n/useI18n'
import { IMAGE_ONLY_TEXT } from '../../utils/chatSendPayload.mjs'
import { useInterrupt } from '../../composables/useInterrupt'
import { isAiDocEnabledForChat } from '../../utils/aidocMeta'
import { chatModelChoice, knowledgeInChat, effortInChat } from '../../utils/chatAgentOverride.mjs'

function filterByRequired(items, requiredIds) {
  if (!requiredIds || requiredIds.length === 0) return []
  return items.filter(item => requiredIds.includes(item.id))
}

function applyMemoryOverride(agent, prompts, config) {
  if (!agent || !Object.prototype.hasOwnProperty.call(agent, 'memoryOverride')) return
  prompts.memoryOverride = agent.memoryOverride
  config.excludedToolNames = [...new Set([...(config.excludedToolNames || []), 'read_memory', 'update_memory'])]
}

function resolveProviderCreds(cfg, providerType) {
  const providers = cfg.providers || []
  const provider = providers.find(item => item.type === providerType || item.id === providerType)
  if (provider) return { apiKey: provider.apiKey || '', baseURL: provider.baseURL || '', model: provider.model || '', type: provider.type || providerType }
  return { apiKey: '', baseURL: '', model: '', type: providerType }
}

function applyProviderCredsToConfig(cfg, providerType) {
  const { apiKey, baseURL, type: resolvedType } = resolveProviderCreds(cfg, providerType)
  const effectiveType = resolvedType || providerType
  if (effectiveType === 'anthropic' || effectiveType === 'openrouter') {
    cfg.apiKey = apiKey
    cfg.baseURL = baseURL
    delete cfg._directAuth
    delete cfg.openaiApiKey
    delete cfg.openaiBaseURL
    cfg._resolvedProvider = undefined
    cfg.defaultProvider = undefined
    return
  }
  if (effectiveType === 'deepseek') {
    cfg.openaiApiKey = apiKey
    cfg.openaiBaseURL = baseURL.replace(/\/+$/, '')
    cfg._resolvedProvider = 'openai'
    cfg._directAuth = true
    cfg.defaultProvider = 'openai'
    delete cfg.apiKey
    delete cfg.baseURL
    return
  }
  cfg.openaiApiKey = apiKey
  cfg.openaiBaseURL = baseURL
  cfg._resolvedProvider = 'openai'
  cfg.defaultProvider = 'openai'
  delete cfg._directAuth
  delete cfg.apiKey
  delete cfg.baseURL
}

const props = defineProps({
  chatId: { type: String, required: true },
  gridChatIds: { type: Array, default: () => [] }
})

const emit = defineEmits(['select', 'swap-chat', 'maximize', 'open-chat-settings', 'open-body-viewer', 'remove-group-agent', 'start-call'])

const { t } = useI18n()

const chatsStore = useChatsStore()
const configStore = useConfigStore()
const agentsStore = useAgentsStore()
const skillsStore = useSkillsStore()
const mcpStore = useMcpStore()
const toolsStore = useToolsStore()
const knowledgeStore = useKnowledgeStore()

// ── Input area state ──
const gpInputText = ref('')
const mentionInputRef = ref(null)
const gpAttachments = ref([])
const gpInputFocused = ref(false)

// ── Interrupt/stop/escape — shared logic with main chat view via useInterrupt.
// Falls back to local refs if ChatsView's provide isn't available (e.g. unit tests).
const _interruptShared = inject('interruptShared', null)
const _interruptFallback = {
  collaborationCancelled: ref(false),
  isInCollaborationLoop: ref(false),
  runningAgentKeys: reactive(new Set()),
}
const _interruptRefs = _interruptShared || _interruptFallback
const { interrupt } = useInterrupt({
  chatId: () => props.chatId,
  inputText: gpInputText,
  attachments: gpAttachments,
  mentionInputRef,
  collaborationCancelled: _interruptRefs.collaborationCancelled,
  isInCollaborationLoop: _interruptRefs.isInCollaborationLoop,
  runningAgentKeys: _interruptRefs.runningAgentKeys,
})

// ── Explicit group audience selection ──
const groupAudienceMode = computed({
  get: () => chat.value?.groupAudienceMode || 'auto',
  set: (val) => {
    if (chat.value) chat.value.groupAudienceMode = val || 'auto'
  },
})

const stickyTarget = computed({
  get: () => chat.value?.groupAudienceAgentIds || [],
  set: (val) => {
    if (chat.value) chat.value.groupAudienceAgentIds = Array.isArray(val) ? val : []
  },
})

const stickyTargetLabel = computed(() => {
  if (!stickyTarget.value?.length) return ''
  const names = stickyTarget.value
    .map(id => agentsStore.getAgentById(id)?.name)
    .filter(Boolean)
  return names.join(', ')
})

// ── Chat agent info (for @mention support) ──
const chatAgentIds = computed(() => {
  const c = chatsStore.chats.find(c => c.id === props.chatId)
  if (!c) return []
  if (c.groupAgentIds?.length > 0) return [...c.groupAgentIds]
  const id = c.systemAgentId || agentsStore.defaultSystemAgent?.id
  return id ? [id] : []
})

const isGroupChat = computed(() => {
  const c = chatsStore.chats.find(c => c.id === props.chatId)
  return c?.isGroupChat ?? false
})

// ── Swap menu state
const showSwapMenu = ref(false)
const swapSearch = ref('')
const swapWrapEl = ref(null)
const swapBtnEl = ref(null)
const swapSearchEl = ref(null)
const swapDropdownPos = reactive({ top: 0, right: 0 })

const swapDropdownStyle = computed(() => ({
  position: 'fixed',
  top: swapDropdownPos.top + 'px',
  left: swapDropdownPos.right + 'px',
  zIndex: 9999,
}))

function toggleSwapMenu() {
  showSwapMenu.value = !showSwapMenu.value
  if (showSwapMenu.value && swapBtnEl.value) {
    const rect = swapBtnEl.value.getBoundingClientRect()
    swapDropdownPos.top = rect.bottom + 6
    // Align right edge of dropdown to right edge of button
    const dropdownWidth = 300
    swapDropdownPos.right = Math.max(8, rect.right - dropdownWidth)
  }
}

const chat = computed(() => chatsStore.chats.find(c => c.id === props.chatId) || null)
const isRunning = computed(() => chat.value?.isRunning ?? false)
const isProductivity = computed(() => chat.value?.mode === 'productivity')
const showModeChip = computed(() => !!chat.value)
const modeLabel = computed(() => isProductivity.value ? t('chats.modeProductivityTooltip') : t('chats.modeChatTooltip'))

// ── Per-tile permission + effort selectors ──
const GP_EFFORT_TIERS = [
  { id: 'low',    tokens: '1,024'  },
  { id: 'medium', tokens: '4,096'  },
  { id: 'high',   tokens: '16,384' },
  { id: 'xhigh',  tokens: '32,768' },
  { id: 'max',    tokens: 'adaptive' },
]
const gpRuntimeMix = computed(() => {
  const c = chat.value
  if (!c) return 'none'
  const ids = c.groupAgentIds?.length ? c.groupAgentIds : [c.systemAgentId || agentsStore.defaultSystemAgent?.id].filter(Boolean)
  return runtimeMix(ids, id => agentsStore.getAgentById(id))
})
const gpPermissionMode = computed(() => chat.value?.permissionMode || 'inherit')
function setGpPermissionMode(val) {
  if (!chat.value) return
  chat.value.permissionMode = val
  chatsStore.persistChat?.(chat.value.id)
  // Mirror ChatsView's live-state plumbing — backend listens for this event
  // so a mid-turn flip propagates to running agent loops in this chat.
  // Key MUST be `chatMode` (the agent:update-permission-mode handler
  // destructures `{ chatMode, chatAllowList }` — a different key gets
  // silently dropped and the live state resets to undefined → 'inherit').
  window.electronAPI?.updatePermissionMode?.(chat.value.id, {
    chatMode: val,
    chatAllowList: JSON.parse(JSON.stringify(chat.value?.chatAllowList || [])),
  })
}
const gpHasAnthropicAgent = computed(() => {
  const c = chat.value
  if (!c) return false
  const ids = []
  if (c.systemAgentId) ids.push(c.systemAgentId)
  if (c.userAgentId)   ids.push(c.userAgentId)
  if (Array.isArray(c.groupAgentIds)) ids.push(...c.groupAgentIds)
  return ids.some(id => {
    const ag = id ? agentsStore.getAgentById(id) : null
    if (!ag?.providerId) return false
    return configStore.getProvider(ag.providerId)?.type === 'anthropic'
  })
})
const gpEffort = computed({
  get: () => chat.value?.effort || 'medium',
  set: (val) => {
    if (!chat.value) return
    chat.value.effort = val
    chatsStore.persistChat?.(chat.value.id)
  },
})

// ── Mode dropdown ──
const showProductivityConfirm = ref(false)
const modeDropdownOpen = ref(false)
const modeDropdownWrapEl = ref(null)

// Flash the mode dropdown for 3s on entry to a freshly-created chat.
// Color is read from the actual chat-tree active row's gradient (mid stop) so
// the flash matches the sidebar highlight for this chat.
function _readChatTreeRgb(chatId) {
  if (!chatId || typeof document === 'undefined') return '37, 99, 235'
  const row = document.querySelector('.chat-tree-row[data-chat-id="' + CSS.escape(chatId) + '"]')
  const bgEl = row?.querySelector('div[aria-hidden="true"]')
  if (!bgEl) return '37, 99, 235'
  const bg = window.getComputedStyle(bgEl).backgroundImage || ''
  const stops = bg.match(/rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)/g)
  if (!stops || stops.length === 0) return '37, 99, 235'
  const mid = stops[Math.floor(stops.length / 2)]
  const m = mid.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/)
  if (!m) return '37, 99, 235'
  return m[1] + ', ' + m[2] + ', ' + m[3]
}
const flashMode = ref(false)
const flashRgb = ref('37, 99, 235')
let _flashTimer = null
watch(
  () => chat.value?.id,
  async () => {
    if (_flashTimer) { clearTimeout(_flashTimer); _flashTimer = null }
    flashMode.value = false
    const createdAt = chat.value?.createdAt
    if (chat.value?.id && createdAt && Date.now() - createdAt < 5000) {
      await nextTick()
      flashRgb.value = _readChatTreeRgb(chat.value?.id)
      flashMode.value = true
      _flashTimer = setTimeout(() => { flashMode.value = false; _flashTimer = null }, 3000)
    }
  },
  { immediate: true }
)

function selectMode(target) {
  modeDropdownOpen.value = false
  if (!chat.value) return
  if ((target === 'productivity') === isProductivity.value) return // no-op when picking current mode
  if (target === 'productivity' && !chat.value.productivityModeNoticeShown) {
    showProductivityConfirm.value = true
    return
  }
  chatsStore.setMode(chat.value.id, target)
}
function confirmProductivitySwitch() {
  showProductivityConfirm.value = false
  if (chat.value) chatsStore.setMode(chat.value.id, 'productivity')
}
function _onModeDropdownDocClick(e) {
  if (!modeDropdownOpen.value) return
  if (modeDropdownWrapEl.value && !modeDropdownWrapEl.value.contains(e.target)) {
    modeDropdownOpen.value = false
  }
}
onMounted(() => document.addEventListener('click', _onModeDropdownDocClick))
onUnmounted(() => {
  document.removeEventListener('click', _onModeDropdownDocClick)
  if (_flashTimer) { clearTimeout(_flashTimer); _flashTimer = null }
})

// ── Swap ──
const collapsedFolders = ref(new Set())
function toggleSwapFolder(id) {
  const s = new Set(collapsedFolders.value)
  s.has(id) ? s.delete(id) : s.add(id)
  collapsedFolders.value = s
}

const swapTree = computed(() => {
  const q = swapSearch.value.toLowerCase()
  const excluded = new Set(props.gridChatIds)

  function matchChat(c) {
    return !excluded.has(c.id) && (!q || (c.title || '').toLowerCase().includes(q))
  }

  function buildTree(nodes) {
    const result = []
    for (const node of nodes) {
      if (node.type === 'folder') {
        const children = (node.children || []).filter(c => c.type === 'chat' && matchChat(c))
        if (!q || children.length > 0 || node.name.toLowerCase().includes(q)) {
          if (children.length > 0) result.push({ ...node, children })
        }
      } else if (matchChat(node)) {
        result.push(node)
      }
    }
    return result
  }

  return buildTree(chatsStore.chatTree)
})

function doSwap(newId) { emit('swap-chat', props.chatId, newId); showSwapMenu.value = false; swapSearch.value = '' }
function onDocClick(e) {
  if (!showSwapMenu.value) return
  // Check if click is inside the button or the teleported dropdown
  if (swapWrapEl.value && swapWrapEl.value.contains(e.target)) return
  const dropdown = document.querySelector('.gp-swap-dropdown')
  if (dropdown && dropdown.contains(e.target)) return
  showSwapMenu.value = false
  swapSearch.value = ''
}
watch(showSwapMenu, v => { if (v) nextTick(() => swapSearchEl.value?.focus()) })

// ── Lifecycle ──
onMounted(() => { document.addEventListener('click', onDocClick) })
onUnmounted(() => { document.removeEventListener('click', onDocClick) })

// ── File attachment helpers ──
async function pickGpFiles() {
  if (!window.electronAPI?.pickFiles) return
  try {
    const results = await window.electronAPI.pickFiles()
    if (results?.length) gpAttachments.value.push(...results)
  } catch { /* ignore */ }
}

function removeGpAttachment(id) {
  gpAttachments.value = gpAttachments.value.filter(a => a.id !== id)
}

function setAudienceMode(mode) {
  groupAudienceMode.value = mode
  if (mode !== 'manual') stickyTarget.value = []
}

function toggleAudienceAgent(agentId) {
  const selected = new Set(stickyTarget.value || [])
  if (selected.has(agentId)) selected.delete(agentId)
  else selected.add(agentId)
  stickyTarget.value = [...selected]
  groupAudienceMode.value = selected.size > 0 ? 'manual' : 'auto'
}

function isAudienceAgentSelected(agentId) {
  return groupAudienceMode.value === 'manual' && stickyTarget.value.includes(agentId)
}

const audienceStatusText = computed(() => {
  if (!isGroupChat.value) return ''
  if (groupAudienceMode.value === 'all') return t('chats.audienceAllStatus')
  if (groupAudienceMode.value === 'manual' && stickyTargetLabel.value) {
    return t('chats.audienceManualStatus', { names: stickyTargetLabel.value })
  }
  return t('chats.audienceAutoStatus')
})

const groupActivityState = computed(() => {
  if (!chat.value?.isGroupChat) return { visible: false, tone: 'idle', text: '' }

  const liveMessages = (chat.value.messages || []).filter(msg => msg.streaming && msg.agentId)
  const liveNames = [...new Set(liveMessages.map(msg => msg.agentName || agentsStore.getAgentById(msg.agentId)?.name).filter(Boolean))]

  if (liveNames.length > 1) {
    return { visible: true, tone: 'live', text: t('chats.activityMultipleResponding', { count: liveNames.length }) }
  }

  if (liveNames.length === 1) {
    const [name] = liveNames
    if (chat.value.isCallingTool && chat.value.currentToolCall) {
      return {
        visible: true,
        tone: 'tool',
        text: t('chats.activityUsingTool', { names: name, tool: chat.value.currentToolCall }),
      }
    }
    const hasText = liveMessages.some(msg => {
      if (msg.content) return true
      return (msg.segments || []).some(seg => seg.type === 'text' && seg.content)
    })
    return {
      visible: true,
      tone: hasText ? 'live' : 'thinking',
      text: t(hasText ? 'chats.activityResponding' : 'chats.activityThinking', { names: name }),
    }
  }

  if (chat.value?.isRunning) {
    return { visible: true, tone: 'routing', text: t('chats.activityChoosing') }
  }

  return { visible: false, tone: 'idle', text: '' }
})

// ── Send from mention input (handles group chat @mention routing) ──
async function onMentionSend(text) {
  const hasAttachments = gpAttachments.value.length > 0
  if (!text?.trim() && !hasAttachments) return
  const chatId = props.chatId
  const targetChat = chatsStore.chats.find(c => c.id === chatId)
  if (!targetChat || targetChat.isRunning) return

  // Guard: refuse to send if any referenced agent is deleted (group + user).
  // Mirrors useSendMessage so the grid-panel mention path enforces the same
  // policy — no silent fallback to default agent.
  {
    const refs = []
    if (targetChat.systemAgentId) refs.push(targetChat.systemAgentId)
    if (Array.isArray(targetChat.groupAgentIds)) refs.push(...targetChat.groupAgentIds)
    if (targetChat.userAgentId) refs.push(targetChat.userAgentId)
    if (refs.some(id => agentsStore.isAgentDeleted(id))) {
      await chatsStore.addMessage(chatId, {
        role: 'assistant',
        content: t('chats.cannotSendDeletedAgent'),
      })
      return
    }
  }

  const pendingAttachments = [...gpAttachments.value]
  gpInputText.value = ''
  gpAttachments.value = []
  mentionInputRef.value?.resetHeight()

  const groupIds = chatAgentIds.value
  if (isGroupChat.value && groupIds.length > 1) {
    // GROUP CHAT: resolve @mention routing
    const groupAgents = groupIds.map(id => agentsStore.getAgentById(id)).filter(Boolean)
    const { mentions, mentionAll } = parseMentions(text, groupAgents)
    const cfg = { ...configStore.config }

    let addressees = mentions
    if (!mentionAll && mentions.length >= 2) {
      try {
        const mentionedAgents = mentions.map(id => {
          const p = agentsStore.getAgentById(id)
          return p ? { id, name: p.name } : null
        }).filter(Boolean)
        const result = await window.electronAPI.resolveAddressees({
          message: text,
          agents: mentionedAgents,
          config: JSON.parse(JSON.stringify(cfg)),
        })
        if (result?.addresseeIds?.length > 0) addressees = result.addresseeIds
      } catch { /* fallback to all mentions */ }
    }

    let respondingIds
    if (mentionAll) {
      respondingIds = [...groupIds]
    } else if (addressees.length > 0) {
      respondingIds = [...new Set(addressees)]
    } else if (groupAudienceMode.value === 'all') {
      respondingIds = [...groupIds]
    } else if (groupAudienceMode.value === 'manual' && stickyTarget.value?.length > 0) {
      respondingIds = stickyTarget.value.filter(id => groupIds.includes(id))
      if (respondingIds.length === 0) {
        respondingIds = [...groupIds]
        setAudienceMode('auto')
      }
    } else {
      try {
        const result = await window.electronAPI.routeGroupAudience({
          message: text,
          agents: groupAgents.map(agent => ({ id: agent.id, name: agent.name, description: agent.description || '' })),
          messages: JSON.parse(JSON.stringify(targetChat.messages || [])),
          config: JSON.parse(JSON.stringify(cfg)),
        })
        respondingIds = result?.audienceIds?.length > 0 ? result.audienceIds : [...groupIds]
      } catch {
        respondingIds = [...groupIds]
      }
    }

    // Add user message
    const attachmentMeta = pendingAttachments.map(a => ({ id: a.id, name: a.name, type: a.type, path: a.path, size: a.size, preview: a.preview, mediaType: a.mediaType }))
    await chatsStore.addMessage(chatId, { role: 'user', content: text, mentions, mentionAll, ...(attachmentMeta.length > 0 ? { attachments: attachmentMeta } : {}) })
    if (targetChat.messages) for (const m of targetChat.messages) if (m.streaming) m.streaming = false

    // Run each responding agent sequentially
    const chatProvider = targetChat.provider || 'anthropic'
    const apiMessages = targetChat.messages
      .filter(m => m.role === 'user' || (m.role === 'assistant' && !m.streaming && m.content))
      .map(m => ({ role: m.role, content: m.content }))

    targetChat.isRunning = true
    try {
      for (const agentId of respondingIds) {
        const defaultAgent = agentsStore.getAgentById(agentId)
        if (!defaultAgent) continue
        const agent = { ...defaultAgent, ...targetChat.agentOverrides?.[agentId] }
        const streamingMsgId = uuidv4()
        await chatsStore.addMessage(chatId, {
          id: streamingMsgId, role: 'assistant', content: '', streaming: true,
          streamingStartedAt: Date.now(), segments: [], agentId, agentName: agent.name,
        })
        const singleCfg = { ...cfg }
        const pProvider = agent.providerId || chatProvider
        applyProviderCredsToConfig(singleCfg, pProvider)
        const pModel = agent.modelId || targetChat.model || null
        if (pModel) singleCfg.customModel = pModel
        singleCfg.chatModel = chatModelChoice(defaultAgent, targetChat)
        singleCfg.reasoningEffort = effortInChat(defaultAgent, targetChat)
        singleCfg.mode = targetChat.mode || 'chat'
        singleCfg.chatWorkingPath = (targetChat.mode === 'productivity' && targetChat.workingPath) ? targetChat.workingPath : null
        singleCfg.aiDocEnabled = isAiDocEnabledForChat(targetChat)
        singleCfg.modeTransitionPending = targetChat.modeTransitionPending ? JSON.parse(JSON.stringify(targetChat.modeTransitionPending)) : null

        const usrAgent = targetChat.userAgentId ? agentsStore.getAgentById(targetChat.userAgentId) : agentsStore.defaultUserAgent
        const agentPrompts = { systemAgentId: agentId, systemAgentName: agent.name, systemAgentDescription: agent.description || '', userAgentId: usrAgent?.id || '__default_user__' }
        if (agent.prompt) agentPrompts.systemAgentPrompt = agent.prompt
        if (usrAgent?.prompt) agentPrompts.userAgentPrompt = usrAgent.prompt
        applyMemoryOverride(agent, agentPrompts, singleCfg)

        try {
          const res = await window.electronAPI.runAgent({
            chatId, messages: JSON.parse(JSON.stringify(apiMessages)),
            config: JSON.parse(JSON.stringify(singleCfg)),
            enabledAgents: [], enabledSkills: JSON.parse(JSON.stringify(filterByRequired(skillsStore.allSkillObjects, agent.requiredSkillIds ?? []))),
            agentPrompts,
            mcpServers: JSON.parse(JSON.stringify(filterByRequired(mcpStore.servers, agent.requiredMcpServerIds ?? []))),
            httpTools: JSON.parse(JSON.stringify(filterByRequired(toolsStore.tools, agent.requiredToolIds ?? []))),

            knowledgeConfig: JSON.parse(JSON.stringify(knowledgeInChat(defaultAgent, targetChat, knowledgeStore.kbConfigs))),
            chatPermissionMode: targetChat.permissionMode || 'inherit',
            chatAllowList: JSON.parse(JSON.stringify(targetChat.chatAllowList || [])),
            chatDangerOverrides: JSON.parse(JSON.stringify(targetChat.chatDangerOverrides || [])),
          })
          const currentChat = chatsStore.chats.find(c => c.id === chatId)
          if (currentChat?.messages) {
            const msg = currentChat.messages.find(m => m.id === streamingMsgId)
            if (msg) {
              if (res.success) { if (!msg.content && res.result) { msg.segments = [{ type: 'text', content: res.result }]; msg.content = res.result } }
              else { msg.segments = [{ type: 'text', content: `Error: ${res.error}` }]; msg.content = `Error: ${res.error}` }
              msg.streaming = false
              if (msg.streamingStartedAt) msg.durationMs = Date.now() - msg.streamingStartedAt
              msg.timestamp = Date.now()
            }
          }
          // Append this agent's reply to apiMessages for next agent's context
          const replyContent = res.success ? (res.result || '') : `Error: ${res.error}`
          apiMessages.push({ role: 'assistant', content: replyContent })
        } catch (err) {
          const currentChat = chatsStore.chats.find(c => c.id === chatId)
          if (currentChat?.messages) {
            const msg = currentChat.messages.find(m => m.id === streamingMsgId)
            if (msg) { msg.content = `Error: ${err.message}`; msg.streaming = false; if (msg.streamingStartedAt) msg.durationMs = Date.now() - msg.streamingStartedAt; msg.timestamp = Date.now() }
          }
        }
      }
    } finally {
      const finChat = chatsStore.chats.find(c => c.id === chatId)
      if (finChat) { finChat.isRunning = false; finChat.isThinking = false }
      if (finChat?.messages) for (const m of finChat.messages) if (m.streaming) { m.streaming = false; if (m.streamingStartedAt) m.durationMs = Date.now() - m.streamingStartedAt; m.timestamp = Date.now() }
      // Mark chat as completed (display logic will show Done label for non-active chats)
      chatsStore.markCompleted(chatId)
      await chatsStore.persist?.()
    }
  } else {
    // SINGLE AGENT: delegate to existing onSend
    await onSend(text, pendingAttachments)
  }
}

// ── Send with attachments ──
async function onSendWithAttachments(text, pendingAttachments, longBlobs) {
  return onSend(text, pendingAttachments, longBlobs)
}

// ── Send (receives text from ChatWindow default input) ──
async function onSend(text, pendingAttachments = [], longBlobs = {}) {
  if (!text && pendingAttachments.length === 0) return
  if (!props.chatId) return
  const chatId = props.chatId
  const targetChat = chatsStore.chats.find(c => c.id === chatId); if (!targetChat) return
  if (targetChat.isRunning) return

  // Guard: refuse to send when chat references a deleted agent.
  {
    const refs = []
    if (targetChat.systemAgentId) refs.push(targetChat.systemAgentId)
    if (Array.isArray(targetChat.groupAgentIds)) refs.push(...targetChat.groupAgentIds)
    if (targetChat.userAgentId) refs.push(targetChat.userAgentId)
    if (refs.some(id => agentsStore.isAgentDeleted(id))) {
      await chatsStore.addMessage(chatId, {
        role: 'assistant',
        content: t('chats.cannotSendDeletedAgent'),
      })
      return
    }
  }
  // Build display content with attachment labels
  let displayContent = text || ''
  if (pendingAttachments.length > 0) {
    // Pictures show as thumbnails; only other files are named.
    const labels = pendingAttachments.filter(a => a.type !== 'image').map(a => `[${t('chats.gridAttached', { name: a.name })}]`).join(' ')
    displayContent = [displayContent, labels].filter(Boolean).join('\n')
  }
  const attachmentMeta = pendingAttachments.map(a => ({
    id: a.id, name: a.name, type: a.type, path: a.path, size: a.size, preview: a.preview, mediaType: a.mediaType
  }))
  if (!window.electronAPI?.runAgent) {
    await chatsStore.addMessage(chatId, { role: 'user', content: displayContent, ...(attachmentMeta.length > 0 ? { attachments: attachmentMeta } : {}) })
    await chatsStore.addMessage(chatId, { role: 'assistant', content: t('chats.gridBrowserMode') })
    return
  }
  const hasLongBlobs = longBlobs && Object.keys(longBlobs).length > 0
  await chatsStore.addMessage(chatId, { role: 'user', content: displayContent, ...(attachmentMeta.length > 0 ? { attachments: attachmentMeta } : {}), ...(hasLongBlobs ? { longBlobs } : {}) })
  const gridAgentId = targetChat.systemAgentId || agentsStore.defaultSystemAgent?.id
  if (targetChat.messages) for (const m of targetChat.messages) if (m.streaming) m.streaming = false
  const streamingMsgId = uuidv4()
  await chatsStore.addMessage(chatId, { id: streamingMsgId, role: 'assistant', content: '', streaming: true, streamingStartedAt: Date.now(), segments: [] })
  targetChat.isRunning = true
  const apiMessages = targetChat.messages.filter(m => m.role === 'user' || (m.role === 'assistant' && !m.streaming && m.content)).map(m => {
    let content = m.content || (m.attachments?.length ? IMAGE_ONLY_TEXT : '')
    if (m.longBlobs && Object.keys(m.longBlobs).length > 0) {
      content = content.replace(/\{\{BLOB:([a-z0-9-]+)\}\}/g, (_, id) => m.longBlobs[id] ?? '')
    }
    return { role: m.role, content }
  })
  const cfg = { ...configStore.config }
  const chatProvider = targetChat.provider || 'anthropic'
  applyProviderCredsToConfig(cfg, chatProvider)
  if (targetChat.model) cfg.customModel = targetChat.model
  cfg.mode = targetChat.mode || 'chat'
  cfg.chatWorkingPath = (targetChat.mode === 'productivity' && targetChat.workingPath) ? targetChat.workingPath : null
  cfg.aiDocEnabled = isAiDocEnabledForChat(targetChat)
  cfg.modeTransitionPending = targetChat.modeTransitionPending ? JSON.parse(JSON.stringify(targetChat.modeTransitionPending)) : null
  const defaultAgent = targetChat.systemAgentId ? agentsStore.getAgentById(targetChat.systemAgentId) : agentsStore.defaultSystemAgent
  const sysAgent = defaultAgent ? { ...defaultAgent, ...targetChat.agentOverrides?.[defaultAgent.id] } : null
  const usrAgent = targetChat.userAgentId ? agentsStore.getAgentById(targetChat.userAgentId) : agentsStore.defaultUserAgent
  const agentPrompts = {}
  if (sysAgent?.name) agentPrompts.systemAgentName = sysAgent.name
  if (sysAgent?.description) agentPrompts.systemAgentDescription = sysAgent.description
  if (sysAgent?.prompt) agentPrompts.systemAgentPrompt = sysAgent.prompt
  if (usrAgent?.prompt) agentPrompts.userAgentPrompt = usrAgent.prompt
  agentPrompts.systemAgentId = sysAgent?.id || '__default_system__'
  agentPrompts.userAgentId = usrAgent?.id || '__default_user__'
  const singleCfg = { ...cfg }
  const agentProvider = sysAgent?.providerId || chatProvider
  applyProviderCredsToConfig(singleCfg, agentProvider)
  const agentModel = sysAgent?.modelId || targetChat.model || null
  if (agentModel) singleCfg.customModel = agentModel
  singleCfg.chatModel = chatModelChoice(defaultAgent, targetChat)
  singleCfg.reasoningEffort = effortInChat(defaultAgent, targetChat)
  applyMemoryOverride(sysAgent, agentPrompts, singleCfg)
  try {
    const res = await window.electronAPI.runAgent({
      chatId, messages: JSON.parse(JSON.stringify(apiMessages)), config: JSON.parse(JSON.stringify(singleCfg)),
      enabledAgents: [], enabledSkills: JSON.parse(JSON.stringify(filterByRequired(skillsStore.allSkillObjects, sysAgent?.requiredSkillIds ?? []))), agentPrompts,
      ...(pendingAttachments.length > 0 ? { currentAttachments: JSON.parse(JSON.stringify(pendingAttachments)) } : {}),
      mcpServers: JSON.parse(JSON.stringify(filterByRequired(mcpStore.servers, sysAgent?.requiredMcpServerIds ?? []))),
      httpTools: JSON.parse(JSON.stringify(filterByRequired(toolsStore.tools, sysAgent?.requiredToolIds ?? []))),
      knowledgeConfig: JSON.parse(JSON.stringify(knowledgeInChat(defaultAgent, targetChat, knowledgeStore.kbConfigs))),
      chatPermissionMode: targetChat.permissionMode || 'inherit',
      chatAllowList: JSON.parse(JSON.stringify(targetChat.chatAllowList || [])),
      chatDangerOverrides: JSON.parse(JSON.stringify(targetChat.chatDangerOverrides || [])),
    })
    if (targetChat.messages) {
      const msg = targetChat.messages.find(m => m.id === streamingMsgId)
      if (msg) {
        if (res.success) { if (!msg.content && res.result) { msg.segments = [{ type: 'text', content: res.result }]; msg.content = res.result } }
        else { msg.segments = [{ type: 'text', content: `Error: ${res.error}` }]; msg.content = `Error: ${res.error}` }
        msg.streaming = false; if (msg.streamingStartedAt) msg.durationMs = Date.now() - msg.streamingStartedAt; msg.timestamp = Date.now()
      }
    }
    await chatsStore.persist?.()
  } catch (err) {
    const tc = chatsStore.chats.find(c => c.id === chatId)
    if (tc?.messages) { const msg = tc.messages.find(m => m.id === streamingMsgId); if (msg) { msg.content = `Error: ${err.message}`; msg.streaming = false; if (msg.streamingStartedAt) msg.durationMs = Date.now() - msg.streamingStartedAt; msg.timestamp = Date.now() } }
  } finally {
    const finChat = chatsStore.chats.find(c => c.id === chatId)
    if (finChat) { finChat.isRunning = false; finChat.isThinking = false }
    if (finChat?.messages) for (const m of finChat.messages) if (m.streaming) { m.streaming = false; if (m.streamingStartedAt) m.durationMs = Date.now() - m.streamingStartedAt; m.timestamp = Date.now() }
    // Mark chat as completed (display logic will show Done label for non-active chats)
    chatsStore.markCompleted(chatId)
  }
}

function stopChat() {
  interrupt(props.chatId)
}

function deleteMessage(msg) {
  if (chatHasExternalAgent(chat.value, agentsStore)) return
  chatsStore.deleteMessage(props.chatId, msg.id)
}
</script>

<style scoped>
.grid-panel { display:flex; flex-direction:column; background:#FFFFFF; overflow:hidden; min-width:0; min-height:0; }

/* ── Input area wrapper ── */
.gp-input-area {
  padding: 0.5rem 0.75rem 0.375rem;
  border-top: 1px solid var(--border, #E5E5EA);
  background: #FFFFFF;
}

.gp-status-row {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  margin-bottom: 0.375rem;
  padding: 0.25rem 0.375rem;
  border-radius: 9999px;
  background: #F0F4FF;
}

.gp-audience-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 1.375rem;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  border: 1px solid #E5E5EA;
  background: #FFFFFF;
  color: #4B5563;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
  flex-shrink: 0;
}

.gp-audience-chip:hover {
  border-color: #D1D5DB;
  color: #1A1A1A;
  background: #F9FAFB;
}

.gp-audience-chip.active {
  border-color: transparent;
  background: linear-gradient(135deg, #0F0F0F 0%, #1A1A1A 40%, #374151 100%);
  color: #FFFFFF;
  box-shadow: 0 2px 8px rgba(0,0,0,0.12);
}

.gp-activity-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  margin-left: auto;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  border: 1px solid transparent;
}

.gp-activity-bar--routing {
  background: #FFFFFF;
  border-color: #E5E5EA;
  color: #1A1A1A;
  box-shadow: 0 1px 3px rgba(0,0,0,0.04);
}

.gp-activity-bar--thinking {
  background: rgba(245, 158, 11, 0.1);
  border-color: rgba(245, 158, 11, 0.16);
  color: #B45309;
}

.gp-activity-bar--live {
  background: rgba(16, 185, 129, 0.1);
  border-color: rgba(16, 185, 129, 0.16);
  color: #047857;
}

.gp-activity-bar--tool {
  background: rgba(124, 58, 237, 0.1);
  border-color: rgba(124, 58, 237, 0.16);
  color: #6D28D9;
}

.gp-activity-pulse {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 9999px;
  background: currentColor;
  box-shadow: 0 0 0 0 currentColor;
  animation: gpActivityPulse 1.2s ease-out infinite;
}

.gp-activity-text {
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@keyframes gpActivityPulse {
  0% { box-shadow: 0 0 0 0 rgba(0,0,0,0.18); }
  70% { box-shadow: 0 0 0 0.55rem rgba(0,0,0,0); }
  100% { box-shadow: 0 0 0 0 rgba(0,0,0,0); }
}

/* ── Attachment preview strip ── */
.gp-attach-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  margin-bottom: 0.375rem;
  padding: 0 0.125rem;
}
.gp-att-img-wrap {
  position: relative;
  width: 4rem;
  height: 4rem;
  border-radius: 0.625rem;
  overflow: hidden;
  border: 1px solid #93C5FD;
  background: #EFF6FF;
  flex-shrink: 0;
}
.gp-att-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.gp-att-remove {
  position: absolute;
  top: 0.125rem;
  right: 0.125rem;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 50%;
  background: rgba(0,0,0,0.55);
  color: #fff;
  border: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}
.gp-att-chip {
  display: flex;
  align-items: center;
  gap: 0.3125rem;
  padding: 0.25rem 0.375rem 0.25rem 0.5rem;
  border-radius: 0.5rem;
  font-size: var(--fs-small, 0.75rem);
  max-width: 11.25rem;
  background: #F5F5F5;
  color: #6B7280;
  border: 1px solid #E5E5EA;
}
.gp-att-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
.gp-att-chip-remove {
  width: 0.875rem;
  height: 0.875rem;
  border-radius: 0.25rem;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.6;
  flex-shrink: 0;
  padding: 0;
}
.gp-att-chip-remove:hover { opacity: 1; }

/* ── Input box row (attach + textarea + stop + send) ── */
.gp-input-box {
  display: flex;
  align-items: flex-end;
  gap: 0.375rem;
  padding: 0.375rem 0.5rem;
  border: 1px solid var(--border, #E5E5EA);
  border-radius: 0.875rem;
  background: #FAFAFA;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.gp-input-box.focused {
  border-color: #1A1A1A;
  background: #FFFFFF;
  box-shadow: 0 0 0 3px rgba(0,0,0,0.04);
}

/* ── Icon buttons (attach, stop, send) ── */
.gp-icon-btn {
  width: 2.125rem;
  height: 2.125rem;
  border-radius: 0.625rem;
  border: none;
  background: #F5F5F5;
  color: #9CA3AF;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: all 0.15s ease;
  margin-bottom: 0.125rem;
  padding: 0;
}
.gp-icon-btn:hover:not(:disabled) { background: #E5E5EA; color: #1A1A1A; }
.gp-icon-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.gp-stop-btn { background: rgba(255,59,48,0.08); color: #FF3B30; }
.gp-stop-btn:hover { background: rgba(255,59,48,0.14) !important; color: #FF3B30 !important; }
.gp-send-btn { background: #E5E5EA; color: #9CA3AF; }
.gp-send-btn.active {
  background: linear-gradient(135deg, #0F0F0F 0%, #1A1A1A 40%, #374151 100%);
  color: #FFFFFF;
  box-shadow: 0 2px 8px rgba(0,0,0,0.12);
}
.gp-send-btn.active:hover { background: linear-gradient(135deg, #1A1A1A 0%, #2D2D2D 40%, #4B5563 100%) !important; color: #FFFFFF !important; }

/* ── Hint bar ── */
.gp-hint-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 0.25rem;
  padding: 0 0.125rem;
}
.gp-hint-left { display: flex; align-items: center; gap: 0.5rem; }
.gp-att-count { font-size: var(--fs-small, 0.75rem); color: #1A1A1A; font-weight: 500; }
.gp-hint-right { font-size: var(--fs-small, 0.75rem); color: #9CA3AF; }

.gp-perm-row {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  margin-top: 0.25rem;
  padding: 0 0.125rem;
  flex-wrap: wrap;
}
.gp-perm-cell { display: flex; align-items: center; gap: 0.25rem; }
.gp-perm-label { font-size: 0.6875rem; color: #6B7280; white-space: nowrap; font-weight: 500; }

/* ── Approval badge (red, pulsing) ── */
.gp-approval-badge {
  display: flex; align-items: center; gap: 0.3125rem;
  padding: 0.1875rem 0.625rem 0.1875rem 0.5rem; border-radius: var(--radius-full, 9999px);
  background: #EF4444;
  color: #FFFFFF; font-family: 'Inter', sans-serif;
  font-size: var(--fs-small, 0.75rem); font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 2px 8px rgba(239,68,68,0.3);
  animation: approvalPulse 1.5s ease-in-out infinite;
}
@keyframes approvalPulse { 0%,100%{ opacity:1; } 50%{ opacity:0.65; } }

/* ── Running badge (black gradient) ── */
.gp-running-badge {
  display: flex; align-items: center; gap: 0.3125rem;
  padding: 0.1875rem 0.625rem 0.1875rem 0.5rem; border-radius: var(--radius-full, 9999px);
  background: linear-gradient(135deg, #0F0F0F 0%, #1A1A1A 40%, #374151 100%);
  color: #FFFFFF; font-family: 'Inter', sans-serif;
  font-size: var(--fs-small, 0.75rem); font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 2px 8px rgba(0,0,0,0.12), 0 1px 3px rgba(0,0,0,0.08);
  animation: gridPulse 1.2s ease-in-out infinite;
}
.gp-running-dot {
  width: 0.375rem; height: 0.375rem; border-radius: 50%;
  background: #FFFFFF;
  animation: gridPulse 1.2s ease-in-out infinite;
}
@keyframes gridPulse { 0%,100%{ opacity:1; } 50%{ opacity:0.4; } }

/* ── Maximize button (icon-only, black gradient) ── */
.gp-maximize-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.875rem;
  height: 1.875rem;
  padding: 0;
  border-radius: 0.5rem;
  border: none;
  background: linear-gradient(135deg, #0F0F0F 0%, #1A1A1A 40%, #374151 100%);
  color: #FFFFFF;
  box-shadow: 0 2px 8px rgba(0,0,0,0.12), 0 1px 3px rgba(0,0,0,0.08);
  cursor: pointer;
  transition: background 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.gp-maximize-btn:hover {
  background: linear-gradient(135deg, #1A1A1A 0%, #2D2D2D 40%, #4B5563 100%);
  box-shadow: 0 2px 12px rgba(0,0,0,0.18), 0 1px 3px rgba(0,0,0,0.10);
}

/* ── Swap button (icon-only, black gradient) ── */
.gp-swap-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.875rem;
  height: 1.875rem;
  padding: 0;
  border-radius: 0.5rem;
  border: none;
  background: linear-gradient(135deg, #0F0F0F 0%, #1A1A1A 40%, #374151 100%);
  color: #FFFFFF;
  box-shadow: 0 2px 8px rgba(0,0,0,0.12), 0 1px 3px rgba(0,0,0,0.08);
  cursor: pointer;
  transition: background 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.gp-swap-btn:hover, .gp-swap-btn.active {
  background: linear-gradient(135deg, #1A1A1A 0%, #2D2D2D 40%, #4B5563 100%);
  box-shadow: 0 2px 12px rgba(0,0,0,0.18), 0 1px 3px rgba(0,0,0,0.10);
}

.gp-swap-wrap { position: relative; }

/* ── Mode dropdown (icon-only button matches gp-maximize-btn / gp-swap-btn) ── */
.gp-mode-dd-wrap {
  position: relative;
  flex-shrink: 0;
}
.gp-mode-dd-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.875rem;
  height: 1.875rem;
  padding: 0;
  border-radius: 0.5rem;
  border: none;
  background: linear-gradient(135deg, #0F0F0F 0%, #1A1A1A 40%, #374151 100%);
  color: #FFFFFF;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.08);
  cursor: pointer;
  transition: background 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.gp-mode-dd-btn:hover {
  background: linear-gradient(135deg, #1A1A1A 0%, #2D2D2D 40%, #4B5563 100%);
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.18), 0 1px 3px rgba(0, 0, 0, 0.10);
}
/* Dark dropdown menu — matches the dark gradient button */
.gp-mode-dd-menu {
  position: absolute;
  top: calc(100% + 0.3125rem);
  right: 0;
  min-width: 14rem;
  display: flex;
  flex-direction: column;
  gap: 0.1875rem;
  padding: 0.3125rem;
  background: #0F0F0F;
  border: 1px solid #2A2A2A;
  border-radius: 0.5625rem;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.3);
  z-index: 1000;
}
.gp-mode-dd-item {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  padding: 0.4375rem 0.5625rem;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 0.375rem;
  cursor: pointer;
  text-align: left;
  font-family: 'Inter', sans-serif;
  transition: background 0.12s, border-color 0.12s;
}
.gp-mode-dd-item:hover {
  background: rgba(255, 255, 255, 0.06);
}
.gp-mode-dd-item.active {
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.04), rgba(255, 255, 255, 0.08));
  border-color: rgba(255, 255, 255, 0.18);
}
.gp-mode-dd-item-head {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  color: #FFFFFF;
}
.gp-mode-dd-item-title {
  font-size: 0.78rem;
  font-weight: 600;
}
.gp-mode-dd-check {
  color: #34D399;
}
.gp-mode-dd-item-desc {
  margin-left: 1.25rem;
  font-size: 0.65rem;
  font-weight: 400;
  color: #9CA3AF;
  line-height: 1.4;
}
</style>

<!-- Unscoped styles for teleported swap dropdown -->
<style>
/* Permission + effort selectors — mirror ChatsView styling so grid tiles
   render identically to the single-chat status bar. */
.permission-mode-select {
  font-family: 'Inter', sans-serif;
  font-size: 0.75rem;
  padding: 0.3rem 0.5rem 0.3rem 0.375rem;
  min-height: 1.375rem;
  border-radius: 0.375rem;
  border: 1px solid transparent;
  background-color: #FFFFFF;
  color: #1A1A1A;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;
  outline: none;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath fill='%231A1A1A' d='M1 1l5 5 5-5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 0.375rem center;
  padding-right: 1.5rem;
  min-width: fit-content;
  vertical-align: middle;
}
.permission-mode-select.pms-inherit         { color: #92400E; background-color: #FEF3C7; }
.permission-mode-select.pms-chat_only       { color: #047857; background-color: #ECFDF5; }
.permission-mode-select.pms-all_permissions { color: #B91C1C; background-color: #FEF2F2; }
.permission-mode-select.pms-effort-low      { color: #0369A1; background-color: #E0F2FE; }
.permission-mode-select.pms-effort-medium   { color: #6D28D9; background-color: #F3E8FF; }
.permission-mode-select.pms-effort-high     { color: #9333EA; background-color: #FAE8FF; }
.permission-mode-select.pms-effort-xhigh    { color: #C2410C; background-color: #FFEDD5; }
.permission-mode-select.pms-effort-max      { color: #B91C1C; background-color: #FEE2E2; }
.permission-mode-select:hover { opacity: 0.85; }
.permission-mode-select:focus { outline: none; }
.permission-mode-select option { background-color: #FFFFFF; color: #1A1A1A; padding: 0.375rem 0.5rem; font-weight: normal; }

.gp-swap-dropdown {
  width: 18.75rem;
  max-height: 25rem;
  background: #0F0F0F;
  border: 1px solid #2A2A2A;
  border-radius: 1rem;
  box-shadow: 0 25px 60px rgba(0,0,0,0.4), 0 8px 24px rgba(0,0,0,0.2);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: gp-swap-enter 0.15s ease-out;
}
@keyframes gp-swap-enter { from { opacity:0; transform:scale(0.96) translateY(4px); } to { opacity:1; transform:scale(1) translateY(0); } }
.gp-swap-header {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 0.875rem 1rem 0.625rem;
  border-bottom: 1px solid #1F1F1F;
  font-family: 'Inter', sans-serif;
  font-size: var(--fs-body, 0.9375rem);
  font-weight: 700;
  color: #FFFFFF;
}
.gp-swap-header-icon {
  width: 1.875rem;
  height: 1.875rem;
  border-radius: 0.5rem;
  background: linear-gradient(135deg, #1A1A1A 0%, #2D2D2D 40%, #4B5563 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: #FFFFFF;
  box-shadow: 0 2px 8px rgba(0,0,0,0.3);
}
.gp-swap-search-wrap {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0.5rem 0.75rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid #2A2A2A;
  border-radius: 0.625rem;
  background: #1A1A1A;
  transition: border-color 0.15s;
}
.gp-swap-search-wrap:focus-within { border-color: #4B5563; }
.gp-swap-search {
  flex: 1;
  padding: 0;
  border: none;
  background: transparent;
  font-size: var(--fs-secondary, 0.875rem);
  font-family: 'Inter', sans-serif;
  outline: none;
  color: #FFFFFF;
}
.gp-swap-search::placeholder { color: #6B7280; }
.gp-swap-list {
  flex: 1;
  overflow-y: auto;
  padding: 0.375rem;
  
}
.gp-swap-list::-webkit-scrollbar { width: 6px; }
.gp-swap-list::-webkit-scrollbar-track { background: transparent; }
.gp-swap-list::-webkit-scrollbar-thumb { background: #374151; border-radius: 9999px; }
.gp-swap-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 0.625rem 0.75rem;
  border: none;
  border-radius: 0.625rem;
  background: transparent;
  cursor: pointer;
  transition: background 0.12s ease;
  gap: 0.625rem;
  text-align: left;
  color: #9CA3AF;
}
.gp-swap-item:hover {
  background: linear-gradient(135deg, #1A1A1A 0%, #2D2D2D 40%, #374151 100%);
}
.gp-swap-item:hover .gp-swap-item-title { color: #FFFFFF; }
.gp-swap-item:hover .gp-swap-item-meta { color: rgba(255,255,255,0.5); }
.gp-swap-item:hover svg { color: #FFFFFF; }
.gp-swap-item-title {
  font-size: var(--fs-secondary, 0.875rem);
  font-weight: 500;
  color: #D1D1D6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 1;
}
.gp-swap-item-meta {
  font-family: 'JetBrains Mono', monospace;
  font-size: 0.625rem;
  font-weight: 500;
  color: #6B7280;
  flex-shrink: 0;
}
.gp-swap-empty {
  padding: 1.5rem 1rem;
  text-align: center;
  font-size: var(--fs-secondary, 0.875rem);
  color: #6B7280;
}
.gp-swap-folder {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  padding: 0.375rem 0.75rem;
  border: none;
  border-radius: 0.5rem;
  background: transparent;
  color: #6B7280;
  font-family: 'Inter', sans-serif;
  font-size: var(--fs-caption, 0.8125rem);
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  transition: background 0.12s, color 0.12s;
}
.gp-swap-folder:hover { background: rgba(255,255,255,0.06); color: #9CA3AF; }
.gp-swap-folder-name { flex: 1; }
.gp-swap-folder-count {
  font-size: 0.7rem;
  background: rgba(255,255,255,0.08);
  border-radius: 0.25rem;
  padding: 0.1rem 0.35rem;
}
.gp-swap-item-indent { padding-left: 1.75rem; }

/* New-chat mode-dropdown attention flash — 3 pulses over 3s, color matches the
   chat-tree active-row palette (per-chat via --flash-rgb inline style). */
@keyframes gp-mode-dd-flash-anim {
  0%   { box-shadow: 0 0 0 0 rgba(var(--flash-rgb), 0); transform: scale(1); }
  10%  { box-shadow: 0 0 0 6px rgba(var(--flash-rgb), 0.75), 0 0 20px 10px rgba(var(--flash-rgb), 0.55); transform: scale(1.06); }
  33%  { box-shadow: 0 0 0 0 rgba(var(--flash-rgb), 0); transform: scale(1); }
  43%  { box-shadow: 0 0 0 6px rgba(var(--flash-rgb), 0.75), 0 0 20px 10px rgba(var(--flash-rgb), 0.55); transform: scale(1.06); }
  66%  { box-shadow: 0 0 0 0 rgba(var(--flash-rgb), 0); transform: scale(1); }
  76%  { box-shadow: 0 0 0 6px rgba(var(--flash-rgb), 0.75), 0 0 20px 10px rgba(var(--flash-rgb), 0.55); transform: scale(1.06); }
  100% { box-shadow: 0 0 0 0 rgba(var(--flash-rgb), 0); transform: scale(1); }
}
.gp-mode-dd-flash {
  animation: gp-mode-dd-flash-anim 3s ease-out 1;
}
</style>
