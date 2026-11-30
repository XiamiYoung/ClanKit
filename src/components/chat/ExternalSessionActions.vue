<template>
  <div v-if="session" class="xs-row">
    <button type="button" class="xs-btn" data-test="open-terminal" v-tooltip="t('external.terminalHint')" @click="openTerminal">{{ t('external.openTerminal') }}</button>
    <button type="button" class="xs-btn" data-test="copy-command" v-tooltip="session.command" @click="copyCommand">
      {{ copied ? t('external.copied') : t('external.copyCommand') }}
    </button>
    <span v-if="error" class="xs-error" role="status">{{ error }}</span>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'
import { useI18n } from '../../i18n/useI18n'

const props = defineProps({
  chatId:  { type: String, required: true },
  agentId: { type: String, required: true },
})

const { t } = useI18n()
const session = ref(null)
const copied = ref(false)
const error = ref('')

watch(() => [props.chatId, props.agentId], async ([chatId, agentId]) => {
  session.value = null
  const result = await window.electronAPI?.external?.session?.(chatId, agentId)
  if (chatId === props.chatId && agentId === props.agentId) session.value = result?.session || null
}, { immediate: true })

async function openTerminal() {
  error.value = ''
  const result = await window.electronAPI.external.openTerminal(props.chatId, props.agentId)
  if (!result?.success) error.value = result?.error || t('external.unavailable')
}

let copyToken = 0
async function copyCommand() {
  await navigator.clipboard.writeText(session.value.command)
  const mine = ++copyToken
  copied.value = true
  setTimeout(() => { if (copyToken === mine) copied.value = false }, 2000)
}
</script>

<style scoped>
.xs-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin-top: 0.375rem; }
.xs-btn {
  padding: 0.2rem 0.5rem;
  border: 1px solid #E5E5EA;
  border-radius: var(--radius-sm);
  background: #FFFFFF;
  color: #374151;
  font-size: var(--fs-small);
  cursor: pointer;
}
.xs-btn:hover { background: linear-gradient(135deg, #0F0F0F, #1A1A1A, #374151); color: #FFFFFF; }
.xs-error { color: #DC2626; font-size: var(--fs-small); }
</style>
