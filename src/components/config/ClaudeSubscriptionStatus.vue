<template>
  <section class="subscription-status">
    <p class="hint">{{ t('claudeSubscription.description') }}</p>
    <label class="form-label" :for="`subscription-path-${provider.id}`">{{ t('claudeSubscription.path') }}</label>
    <input :id="`subscription-path-${provider.id}`" v-model="provider.settings.executablePath" class="field" type="text" />
    <p class="hint">{{ t('claudeSubscription.loginHint') }}</p>
    <div class="subscription-command">
      <code>claude auth login --claudeai</code>
      <AppButton size="compact" @click="copyCommand">{{ t('claudeSubscription.copy') }}</AppButton>
    </div>
    <div class="subscription-actions">
      <AppButton size="compact" :disabled="checking" @click="check">{{ t('claudeSubscription.check') }}</AppButton>
      <AppButton size="compact" :disabled="testing || !provider.model" @click="test">{{ t('claudeSubscription.test') }}</AppButton>
    </div>
    <p class="hint">{{ t('claudeSubscription.testCost') }}</p>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="testStatus" role="status">{{ testStatus }}</p>
  </section>
</template>
<script setup>
import { ref } from 'vue'
import { useI18n } from '../../i18n/useI18n'
import AppButton from '../common/AppButton.vue'
import { useConfigStore } from '../../stores/config'
const props = defineProps({ provider: { type: Object, required: true } })
const emit = defineEmits(['checked'])
const { t } = useI18n()
const configStore = useConfigStore()
const status = ref('')
const testStatus = ref('')
const checking = ref(false)
const testing = ref(false)
/** The reason in the app language, with the time a used-up allowance returns. */
function explain({ errorCode, error, resetsAt }) {
  if (!errorCode) return error
  const label = t(`claudeSubscription.errors.${errorCode.replace('claude_subscription.', '')}`)
  return resetsAt ? `${label} ${new Date(resetsAt * 1000).toLocaleString()}` : label
}
async function copyCommand() { await navigator.clipboard.writeText('claude auth login --claudeai') }
async function check() {
  checking.value = true
  try {
    await configStore.saveConfig({ providers: configStore.config.providers })
    const result = await window.electronAPI.claudeSubscriptionPreflight({ providerId: props.provider.id })
    status.value = result.success ? `${result.executablePath} · ${result.version} · ${result.subscriptionType}` : explain(result)
    if (result.success) emit('checked')
  } catch (error) { status.value = error.message } finally { checking.value = false }
}
async function test() {
  testing.value = true
  try {
    await configStore.saveConfig({ providers: configStore.config.providers })
    const result = await window.electronAPI.claudeSubscriptionTestMessage({ providerId: props.provider.id, model: props.provider.model })
    testStatus.value = result.success ? `${result.text}${result.overage ? ' · ' + t('claudeSubscription.overage') : ''}` : explain(result)
  } catch (error) { testStatus.value = error.message } finally { testing.value = false }
}
</script>
<style scoped>
.subscription-status { display: grid; gap: 0.5rem; margin-bottom: 1rem; }
.subscription-command, .subscription-actions { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
.subscription-command code { color: var(--text-primary); font-size: var(--fs-secondary); }
</style>
