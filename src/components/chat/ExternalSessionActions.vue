<template>
  <div v-if="session" class="xs-row">
    <button type="button" class="xs-btn" data-test="open-terminal" v-tooltip="t('external.openTerminal')" :aria-label="t('external.openTerminal')" @click="openTerminal">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></svg>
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

</script>

<style scoped>
.xs-row { display: flex; align-items: center; }
.xs-btn {
  width: 1.75rem;
  height: 1.75rem;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--text-primary);
  color: var(--bg-card);
  opacity: 0;
  transition: background 0.15s, opacity 0.15s;
  cursor: pointer;
}
.xs-btn:hover { background: linear-gradient(135deg, #0F0F0F, #1A1A1A, #374151); color: #FFFFFF; }
.xs-error { position: absolute; right: 0; top: 2rem; width: max-content; max-width: 18rem; padding: 0.5rem; background: var(--bg-card); color: var(--text-primary); border: 1px solid var(--border); border-radius: var(--radius-sm); font-size: var(--fs-small); }
</style>
