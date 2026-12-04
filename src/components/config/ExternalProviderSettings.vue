<template>
  <div class="xp">
    <p class="hint">{{ t('external.driverNote', { tool: tool.name }) }}</p>
    <SubscriptionUsage :provider-id="provider.id" :name="tool.name" :provider-type="provider.type" />

    <div class="form-group">
      <label class="form-label" for="xp-program">{{ t('external.programPath') }}</label>
      <div class="xp-path">
        <input id="xp-program" class="field font-mono" data-test="program" :value="shownPath" :placeholder="t('external.programPathHint')" spellcheck="false" @change="setProgram($event.target.value.trim())" />
        <AppTooltip :text="t('common.selectFolder')">
          <AppButton variant="primary" size="icon" data-test="pick-folder" :aria-label="t('common.selectFolder')" @click="pickFolder">
            <svg class="xp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          </AppButton>
        </AppTooltip>
        <AppTooltip :text="t('external.findProgram')">
          <AppButton variant="primary" size="icon" data-test="find-program" :aria-label="t('external.findProgram')" @click="findProgram">
            <svg class="xp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          </AppButton>
        </AppTooltip>
        <AppTooltip :text="t('common.openInExplorer')">
          <AppButton variant="primary" size="icon" data-test="open-folder" :aria-label="t('common.openInExplorer')" :disabled="!shownPath" @click="openFolder">
            <svg class="xp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </AppButton>
        </AppTooltip>
      </div>
      <p v-if="locateProblem" class="xp-error" role="status">{{ t(locateProblem, { tool: tool.name }) }}</p>
      <p v-else class="hint">{{ t('external.programFolderHint', { tool: tool.name }) }}</p>
    </div>

    <p v-if="probing" class="hint">{{ t('external.checking', { tool: tool.name }) }}</p>
    <p v-else-if="problem" class="xp-error" role="status">{{ problem }}</p>
    <div class="xp-test">
      <AppButton size="compact" data-test="test" :disabled="testing" :loading="testing" @click="testConnection">{{ t('external.test') }}</AppButton>
      <span v-if="testResult" data-test="test-result" role="status" class="xp-result" :class="testResult.success ? 'success' : 'error'">
        <svg v-if="testResult.success" class="xp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
        <svg v-else class="xp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        <span>{{ testResult.success ? t('external.testSuccess', { text: testResult.text }) : testResult.error }}</span>
      </span>
    </div>
    <p class="hint">{{ t('external.testHint') }}</p>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useConfigStore } from '../../stores/config'
import { useI18n } from '../../i18n/useI18n'
import { externalTool } from '../../utils/externalAgents'
import AppButton from '../common/AppButton.vue'
import AppTooltip from '../common/AppTooltip.vue'
import SubscriptionUsage from '../common/SubscriptionUsage.vue'

// The settings are edited in place; the provider page saves them like those of any other provider.
const props = defineProps({
  provider: { type: Object, required: true },
  // The setup wizard needs to know the tool works. Starting it takes a while, so nothing else does.
  autoCheck: { type: Boolean, default: false },
})

const emit = defineEmits(['checked'])
const { t } = useI18n()
const configStore = useConfigStore()

const tool = computed(() => externalTool(props.provider.type))

const probing = ref(false)
const testing = ref(false)
const testResult = ref(null)
const problem = ref('')
const locateProblem = ref('')
const shownPath = computed(() => props.provider.settings.executablePath || '')
let generation = 0
let locating = 0

async function check() {
  emit('checked', false)
  const mine = ++generation
  problem.value = ''
  const probe = window.electronAPI?.external?.probe
  if (!probe) return
  probing.value = true
  const result = await probe(tool.value.id, { executablePath: props.provider.settings.executablePath || '' })
    .catch(error => ({ success: false, error: error.message }))
  if (mine !== generation) return
  probing.value = false
  if (result?.success) {
    emit('checked', true)
  } else {
    problem.value = result?.error || t('external.unavailable')
  }
}

function set(key, value) {
  props.provider.settings[key] = value || null
  testResult.value = null
}

async function testConnection() {
  testing.value = true
  testResult.value = null
  try {
    if (!window.electronAPI?.external?.test) throw new Error(t('external.unavailable'))
    await configStore.saveConfig({ providers: configStore.config.providers })
    testResult.value = await window.electronAPI.external.test(tool.value.id, {
      executablePath: props.provider.settings.executablePath || '',
    })
  } catch (error) { testResult.value = { success: false, error: error.message } }
  finally { testing.value = false }
}

/** Look for the program without starting it, so the field can show where it is. */
async function locate(executablePath) {
  const mine = ++locating
  const result = await window.electronAPI?.external?.locate?.(tool.value.id, { executablePath })
    .catch(() => null)
  return mine === locating ? result : null
}

/** A saved path is left alone unless the user has just set it; a missing one is searched for. */
async function refresh({ validate = false } = {}) {
  generation++
  probing.value = false
  problem.value = ''
  locateProblem.value = ''
  emit('checked', false)
  const chosen = shownPath.value
  if (chosen && props.autoCheck) check()
  if (chosen && !validate) return
  const result = await locate(chosen)
  if (!result?.success) return
  if (chosen) {
    if (!result.found) locateProblem.value = 'external.programMissing'
  } else if (result.found) setProgram(result.folder)
  else locateProblem.value = 'external.programNotFound'
}

function setProgram(value) {
  set('executablePath', value)
  refresh({ validate: true })
}

async function pickFolder() {
  const folder = await window.electronAPI?.obsidian?.pickFolder()
  if (folder) setProgram(folder)
}

async function findProgram() {
  const result = await locate('')
  if (result?.found) setProgram(result.folder)
  else if (result) locateProblem.value = 'external.programNotFound'
}

function openFolder() {
  window.electronAPI?.showInFolder?.(shownPath.value)
}

watch(() => props.provider.id, () => refresh(), { immediate: true })
</script>

<style scoped>
.xp { display: flex; flex-direction: column; gap: 0.75rem; }
.form-label { display: block; margin-bottom: 0.375rem; font-size: var(--fs-body); font-weight: 500; color: var(--text-primary); }
.hint { margin: 0.25rem 0 0; font-size: var(--fs-caption); color: var(--text-primary); }
.field {
  width: 100%; display: block; padding: 0.5625rem 0.75rem; border-radius: var(--radius-sm);
  background: var(--bg-card); border: 1px solid var(--border); color: var(--text-primary);
  font-size: var(--fs-body); outline: none;
}
.field::placeholder { color: var(--text-muted); }
.field:focus { border-color: var(--text-primary); }
.xp-path { display: flex; gap: 0.375rem; align-items: stretch; }
.xp-path .field { flex: 1; min-width: 0; }
.xp-icon { width: 0.875rem; height: 0.875rem; }
.xp-test { display: flex; flex-wrap: wrap; align-items: center; gap: 0.625rem; }
.xp-result { display: inline-flex; align-items: center; gap: 0.25rem; font-size: var(--fs-small); font-weight: 600; overflow-wrap: anywhere; }
.xp-result.success { color: #22C55E; }
.xp-result.error { color: #EF4444; }
.xp-result .xp-icon { flex-shrink: 0; }
.xp-error { color: #DC2626; font-size: var(--fs-small); overflow-wrap: anywhere; }
</style>
