<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from '../../i18n/useI18n'
import AppButton from '../common/AppButton.vue'
const props = defineProps({ provider: { type: Object, required: true } })
const emit = defineEmits(['signed-in', 'signed-out'])
const { t } = useI18n()
const waiting = ref(false), email = ref(''), error = ref(''), link = ref('')
let disposed = false
onMounted(async () => {
  const status = await window.electronAPI.chatgpt.status({ providerId: props.provider.id })
  email.value = status.email || ''
  if (!status.signedIn && props.provider.apiKey) { props.provider.apiKey = ''; emit('signed-out') }
})
onBeforeUnmount(() => { disposed = true; if (waiting.value) window.electronAPI.chatgpt.loginCancel({ providerId: props.provider.id }) })
async function signIn(openBrowser) {
  error.value = ''; waiting.value = true
  try {
    const result = await window.electronAPI.chatgpt.loginStart({ providerId: props.provider.id, authBaseURL: props.provider.settings.authBaseURL, resource: props.provider.baseURL, openBrowser })
    if (!result.success) throw new Error(result.error)
    link.value = openBrowser ? '' : result.url
    if (!openBrowser) await navigator.clipboard.writeText(result.url)
    const outcome = await window.electronAPI.chatgpt.loginWait({ providerId: props.provider.id })
    if (!outcome.success) throw new Error(outcome.error)
    if (disposed) return
    email.value = outcome.email || ''; props.provider.apiKey = `chatgpt-oauth:${props.provider.id}`; emit('signed-in')
  } catch (e) { if (!disposed) error.value = e.message }
  finally { if (!disposed) waiting.value = false }
}
async function signOut() { await window.electronAPI.chatgpt.logout({ providerId: props.provider.id }); props.provider.apiKey = ''; email.value = ''; emit('signed-out') }
const viewUsage = () => window.electronAPI.openExternal('https://chatgpt.com/#settings/Usage')
const cancel = () => window.electronAPI.chatgpt.loginCancel({ providerId: props.provider.id })
</script>
<template>
  <div class="chatgpt-signin">
    <template v-if="provider.apiKey">
      <p>{{ t('chatgpt.signedInAs', { email: email || 'ChatGPT' }) }}</p>
      <AppButton size="compact" @click="signOut">{{ t('chatgpt.signOut') }}</AppButton>
      <AppButton size="compact" @click="viewUsage">{{ t('chatgpt.viewUsage') }}</AppButton>
    </template>
    <template v-else-if="waiting">
      <p>{{ t('chatgpt.waiting') }}</p><p v-if="link" class="chatgpt-link">{{ link }}</p>
      <AppButton size="compact" @click="cancel">{{ t('common.cancel') }}</AppButton>
    </template>
    <template v-else>
      <AppButton size="compact" @click="signIn(true)">{{ t('chatgpt.signIn') }}</AppButton>
      <AppButton size="compact" @click="signIn(false)">{{ t('chatgpt.copyLink') }}</AppButton>
    </template>
    <p>{{ t('chatgpt.usageNote') }}</p><p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.chatgpt-signin { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; font-size: var(--fs-small); color: var(--text-secondary); }
.chatgpt-signin p { width: 100%; margin: 0; }
.chatgpt-link { overflow-wrap: anywhere; }
</style>
