<template>
  <div class="native-list">
    <p v-if="!enabled" class="native-note">{{ t('external.nativeOff') }}</p>
    <template v-else>
      <div class="native-head">
        <span class="native-note">{{ kind === 'mcp' ? t('external.nativeMcpScope') : items.length ? t('external.nativeCount', { count: items.length }) : '' }}</span>
        <AppButton size="compact" :disabled="state === 'loading'" @click="load">{{ t('external.nativeRefresh') }}</AppButton>
      </div>
      <p v-if="state === 'loading'" class="native-note" role="status">{{ t('external.nativeLoading') }}</p>
      <p v-else-if="state === 'failed'" class="native-note native-error" role="status">{{ t('external.nativeFailed') }} {{ error }}</p>
      <p v-else-if="state === 'unknown'" class="native-note" role="status">{{ t('external.nativeUnknown') }}</p>
      <p v-else-if="!items.length" class="native-note">{{ t('external.nativeEmpty') }}</p>
      <ul v-else class="native-items" :class="{ 'native-tags': kind === 'skills' }">
        <li v-for="item in items" :key="item.name" class="native-item">
          <span class="native-name">{{ item.name }}</span>
          <span v-if="item.status" class="native-status">{{ statusLabel(item.status) }}</span>
        </li>
      </ul>
    </template>
  </div>
</template>

<script setup>
// What an external tool reports about its own MCP servers or skills.
import { ref, watch } from 'vue'
import AppButton from '../common/AppButton.vue'
import { useI18n } from '../../i18n/useI18n'

const props = defineProps({
  providerId: { type: String, required: true },
  kind: { type: String, required: true },
  enabled: { type: Boolean, required: true },
})

const { t } = useI18n()
const state = ref('loading')
const items = ref([])
const error = ref('')
// Only the answer to the latest request is shown.
let latest = 0

const STATUS_KEYS = { connected: 'connected', connecting: 'connecting', failed: 'failed', 'needs-auth': 'needsAuth', disabled: 'disabled' }
const statusLabel = status => STATUS_KEYS[status] ? t(`external.mcpStatus.${STATUS_KEYS[status]}`) : status

async function load() {
  const request = ++latest
  if (!props.enabled) return
  state.value = 'loading'
  error.value = ''
  const mcp = props.kind === 'mcp'
  let response
  try {
    response = await window.electronAPI.external.nativeSources(props.providerId, { nativeMcp: mcp, nativeSkills: !mcp })
  } catch (err) {
    response = { success: false, error: err.message }
  }
  if (request !== latest) return
  const section = response?.success ? response[props.kind] : null
  state.value = section?.state || 'failed'
  error.value = response?.error || ''
  items.value = mcp ? section?.servers || [] : (section?.names || []).map(name => ({ name }))
}

watch(() => [props.providerId, props.kind, props.enabled], load, { immediate: true })
</script>

<style scoped>
.native-list { display: flex; flex-direction: column; gap: 0.5rem; }
.native-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.native-note { margin: 0; font-size: var(--fs-small); color: #9CA3AF; line-height: 1.5; }
.native-error { color: #F87171; }
.native-items { margin: 0; padding: 0; list-style: none; max-height: 10rem; overflow-y: auto; }
.native-item { display: flex; justify-content: space-between; gap: 0.75rem; padding: 0.25rem 0; font-size: var(--fs-small); color: #E5E7EB; border-bottom: 1px solid #2A2A2A; }
.native-name { overflow-wrap: anywhere; }
.native-tags { display: flex; flex-wrap: wrap; gap: 0.25rem; }
.native-tags .native-item { padding: 0.125rem 0.5rem; border: 1px solid #2A2A2A; border-radius: var(--radius-full); color: #9CA3AF; }
.native-status { flex-shrink: 0; color: #9CA3AF; }
</style>
