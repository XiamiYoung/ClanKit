<template>
  <div class="xp">
    <p class="hint">{{ t('external.driverNote', { tool: tool.name }) }}</p>

    <div class="form-group">
      <label class="form-label" for="xp-source">{{ t('external.modelSource') }}</label>
      <select id="xp-source" class="field" data-test="source" :value="provider.settings.sourceProviderId || ''" @change="set('sourceProviderId', $event.target.value)">
        <option value="">{{ t('external.ownLogin', { tool: tool.name }) }}</option>
        <option v-for="source in sources" :key="source.id" :value="source.id">{{ source.name }}</option>
      </select>
      <p v-if="provider.settings.sourceProviderId" class="hint">{{ t('external.providerNote') }}</p>
    </div>

    <div class="form-group">
      <label class="form-label" for="xp-mode">{{ t('external.mode') }}</label>
      <select id="xp-mode" class="field" data-test="mode" :value="provider.settings.mode || ''" @change="set('mode', $event.target.value)">
        <option value="">{{ t('external.toolDefault') }}</option>
        <option v-for="mode in modes" :key="mode.id" :value="mode.id">{{ mode.name }}</option>
      </select>
      <p class="hint">{{ t('external.modeShared') }}</p>
      <p v-if="tool.id === 'codex'" class="hint" data-test="mode-hint">{{ t('external.codexModeHint') }}</p>
    </div>

    <div class="form-group">
      <label class="form-label" for="xp-program">{{ t('external.programPath') }}</label>
      <input id="xp-program" class="field font-mono" data-test="program" :value="provider.settings.executablePath || ''" :placeholder="t('external.programPathHint')" spellcheck="false" @change="setProgram($event.target.value.trim())" />
    </div>

    <div class="xp-status">
      <AppButton size="compact" data-test="check" :disabled="probing" :loading="probing" @click="check">{{ t('external.check') }}</AppButton>
      <span v-if="probing" class="hint">{{ t('external.checking', { tool: tool.name }) }}</span>
      <span v-else-if="problem" class="xp-error">{{ problem }}</span>
      <span v-else-if="program" class="hint">{{ t('external.found', { path: program }) }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useConfigStore } from '../../stores/config'
import { useI18n } from '../../i18n/useI18n'
import { externalTool } from '../../utils/externalAgents'
import AppButton from '../common/AppButton.vue'

// The settings are edited in place; the provider page saves them like those of any other provider.
const props = defineProps({
  provider: { type: Object, required: true },
})

const emit = defineEmits(['checked'])
const { t } = useI18n()
const configStore = useConfigStore()

const tool = computed(() => externalTool(props.provider.type))

const sources = computed(() => (configStore.config.providers || [])
  .filter(entry => tool.value.sourceTypes.includes(entry.type) &&
    (configStore.activeProviders.includes(entry.id) || entry.id === props.provider.settings.sourceProviderId))
  .map(entry => ({ id: entry.id, name: configStore.getProviderDisplayName(entry) || entry.id })))

const offered = ref([])
const probing = ref(false)
const problem = ref('')
const program = ref('')
let generation = 0

// A saved mode stays selectable when the tool cannot be asked what it offers.
const modes = computed(() => {
  const current = props.provider.settings.mode
  return current && !offered.value.some(mode => mode.id === current) ? [...offered.value, { id: current, name: current }] : offered.value
})

async function check() {
  emit('checked', false)
  const mine = ++generation
  offered.value = []
  problem.value = ''
  program.value = ''
  const probe = window.electronAPI?.external?.probe
  if (!probe) return
  probing.value = true
  const result = await probe(tool.value.id, { executablePath: props.provider.settings.executablePath || '' })
    .catch(error => ({ success: false, error: error.message }))
  if (mine !== generation) return
  probing.value = false
  if (result?.success) {
    offered.value = result.modes || []
    program.value = result.path || ''
    emit('checked', true)
  } else {
    problem.value = result?.error || t('external.unavailable')
  }
}

function set(key, value) {
  props.provider.settings[key] = value || null
}

function setProgram(value) {
  set('executablePath', value)
  check()
}

watch(() => props.provider.id, check, { immediate: true })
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
.xp-status { display: flex; flex-wrap: wrap; align-items: center; gap: 0.625rem; }
.xp-status .hint { margin: 0; overflow-wrap: anywhere; }
.xp-error { color: #DC2626; font-size: var(--fs-small); overflow-wrap: anywhere; }
</style>
