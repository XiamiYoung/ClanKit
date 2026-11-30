<template>
  <div class="xr">
    <label class="xr-label" for="xr-runtime">{{ t('external.driver') }}</label>
    <select id="xr-runtime" class="xr-control" data-test="runtime" :value="runtime" :disabled="readOnly" @change="selectRuntime($event.target.value)">
      <option value="clankit">ClanKit</option>
      <option v-for="tool in TOOLS" :key="tool.id" :value="tool.id">{{ tool.name }}</option>
    </select>

    <template v-if="isExternal">
      <p class="xr-note">{{ t('external.driverNote', { tool: toolName }) }}</p>

      <label class="xr-label" for="xr-source">{{ t('external.modelSource') }}</label>
      <select id="xr-source" class="xr-control" data-test="source" :value="providerId || ''" :disabled="readOnly" @change="selectSource($event.target.value)">
        <option value="">{{ t('external.ownLogin', { tool: toolName }) }}</option>
        <option v-for="provider in providerOptions" :key="provider.id" :value="provider.id">{{ provider.name }}</option>
      </select>
      <p v-if="providerId" class="xr-note">{{ t('external.providerNote') }}</p>

      <label class="xr-label" for="xr-model">{{ t('agents.model') }}</label>
      <template v-if="providerId">
        <input id="xr-model" class="xr-control" data-test="model" list="xr-provider-models" :value="model || ''" :disabled="readOnly" :placeholder="t('external.providerModel')" spellcheck="false" @change="$emit('update:model', $event.target.value.trim() || null)" />
        <datalist id="xr-provider-models">
          <option v-for="entry in providerModels" :key="entry.id" :value="entry.id" />
        </datalist>
      </template>
      <select v-else id="xr-model" class="xr-control" data-test="model" :value="model || ''" :disabled="readOnly" @change="$emit('update:model', $event.target.value || null)">
        <option value="">{{ t('external.toolDefault') }}</option>
        <option v-for="entry in withCurrent(offered.models, model)" :key="entry.id" :value="entry.id">{{ entry.name }}</option>
      </select>

      <label class="xr-label" for="xr-mode">{{ t('external.mode') }}</label>
      <select id="xr-mode" class="xr-control" data-test="mode" :value="mode || ''" :disabled="readOnly" @change="$emit('update:mode', $event.target.value || null)">
        <option value="">{{ t('external.toolDefault') }}</option>
        <option v-for="entry in withCurrent(offered.modes, mode)" :key="entry.id" :value="entry.id">{{ entry.name }}</option>
      </select>
      <p v-if="runtime === 'codex'" class="xr-note" data-test="mode-hint">{{ t('external.codexModeHint') }}</p>

      <template v-if="needsProgram || programPath">
        <label class="xr-label" for="xr-program">{{ t('external.programPath') }}</label>
        <input id="xr-program" class="xr-control" data-test="program" :value="programPath" :disabled="readOnly" :placeholder="t('external.programPathHint')" spellcheck="false" @change="saveProgramPath($event.target.value.trim())" />
      </template>

      <p v-if="probing" class="xr-note">{{ t('external.checking', { tool: toolName }) }}</p>
      <p v-else-if="probeError" class="xr-error">{{ probeError }}</p>
    </template>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useConfigStore } from '../../stores/config'
import { useModelsStore } from '../../stores/models'
import { useI18n } from '../../i18n/useI18n'
import { EXTERNAL_TOOLS as TOOLS, isExternalRuntime, compatibleProviderTypes } from '../../utils/externalAgents'

const props = defineProps({
  runtime:    { type: String, default: 'clankit' },
  mode:       { type: String, default: null },
  model:      { type: String, default: null },
  providerId: { type: String, default: null },
  readOnly:   { type: Boolean, default: false },
})
const emit = defineEmits(['update:runtime', 'update:mode', 'update:model', 'update:providerId'])

const { t } = useI18n()
const configStore = useConfigStore()
const modelsStore = useModelsStore()

const isExternal = computed(() => isExternalRuntime(props.runtime))
const toolName = computed(() => TOOLS.find(tool => tool.id === props.runtime)?.name || '')

const providerOptions = computed(() => {
  const types = compatibleProviderTypes(props.runtime)
  return (configStore.config.providers || [])
    .filter(provider => types.includes(provider.type) && (configStore.activeProviders.includes(provider.id) || provider.id === props.providerId))
    .map(provider => ({ id: provider.id, name: configStore.getProviderDisplayName(provider) || provider.id }))
})
const providerModels = computed(() => (props.providerId ? modelsStore.getModelsForProvider(props.providerId) || [] : []))

// A saved value stays selectable when the tool cannot be asked what it offers.
const withCurrent = (list, current) => (current && !list.some(entry => entry.id === current) ? [...list, { id: current, name: current }] : list)

const offered = ref({ modes: [], models: [] })
const probing = ref(false)
const probeError = ref('')
const needsProgram = ref(false)
let generation = 0

const programPath = computed(() => configStore.config.externalAgents?.[props.runtime]?.executablePath || '')

async function ask(runtime) {
  const mine = ++generation
  needsProgram.value = false
  offered.value = { modes: [], models: [] }
  probeError.value = ''
  probing.value = false
  const probe = window.electronAPI?.external?.probe
  if (!isExternalRuntime(runtime) || props.readOnly || !probe) return
  probing.value = true
  const result = await probe(runtime).catch(error => ({ success: false, error: error.message }))
  if (mine !== generation) return
  probing.value = false
  if (result?.success) offered.value = { modes: result.modes || [], models: result.models || [] }
  else {
    probeError.value = result?.error || t('external.unavailable')
    needsProgram.value = result?.found === false
  }
}

watch(() => props.runtime, ask, { immediate: true })

// For an install that is not in a usual place.
async function saveProgramPath(executablePath) {
  const runtime = props.runtime
  await configStore.saveConfig({ externalAgents: { ...configStore.config.externalAgents, [runtime]: { executablePath } } })
  await ask(runtime)
}

// Mode, model and source belong to one tool.
function selectRuntime(value) {
  emit('update:runtime', value)
  emit('update:mode', null)
  emit('update:model', null)
  emit('update:providerId', null)
}

function selectSource(value) {
  emit('update:providerId', value || null)
  emit('update:model', null)
}
</script>

<style scoped>
.xr { display: flex; flex-direction: column; flex-shrink: 0; gap: 0.375rem; }
.xr-label { font-size: var(--fs-secondary); font-weight: 600; color: #9CA3AF; }
.xr-control {
  width: 100%;
  padding: 0.5rem 0.625rem;
  border: 1px solid #2A2A2A;
  border-radius: var(--radius-sm);
  background: #1A1A1A;
  color: #FFFFFF;
  font-size: var(--fs-secondary);
}
.xr-control:disabled { opacity: 0.5; cursor: not-allowed; }
.xr-note { margin: 0; font-size: var(--fs-small); color: #9CA3AF; line-height: 1.5; }
.xr-error { margin: 0; font-size: var(--fs-small); color: #F87171; line-height: 1.5; overflow-wrap: anywhere; }
</style>
