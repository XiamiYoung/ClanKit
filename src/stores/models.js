import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { useConfigStore } from './config'
import { externalTool } from '../utils/externalAgents'

/**
 * Unified model cache store.
 * Models are persisted to provider-models.json keyed by provider instance ID.
 * On startup, loadFromDisk() hydrates the cache. ConfigView fetch updates + persists.
 */
export const useModelsStore = defineStore('models', () => {
  const configStore = useConfigStore()

  // ── Core state ──────────────────────────────────────────────────────────
  // { [providerInstanceId]: { type, models: [{id, name, context_length}], updatedAt } }
  const providerModels = ref({})
  const modelFetchErrors = ref({})
  const loadingProviders = ref({})  // { [providerInstanceId]: true }
  const enrichingProviders = ref({}) // { [providerInstanceId]: true }

  // ── Load / persist ──────────────────────────────────────────────────────

  async function loadFromDisk() {
    if (!window.electronAPI?.loadModelCache) return
    const data = await window.electronAPI.loadModelCache()
    if (data && typeof data === 'object') {
      providerModels.value = data
      await _enrichCachedFromCatalog()
    }
  }

  // Fill in context_length / max_output_tokens on any cached models that are missing them,
  // using the bundled litellm catalog on the backend. Runs once after hydration.
  async function _enrichCachedFromCatalog() {
    if (!window.electronAPI?.enrichModelsFromCatalog) return
    let changed = false
    const next = { ...providerModels.value }
    for (const [providerId, entry] of Object.entries(next)) {
      if (entry?.type === 'claude_subscription') continue
      if (!entry?.models?.length) continue
      const needsEnrich = entry.models.some(m =>
        !m.context_length || !m.max_output_tokens ||
        (m.input_cost_per_token == null && m.output_cost_per_token == null)
      )
      if (!needsEnrich) continue
      try {
        const res = await window.electronAPI.enrichModelsFromCatalog(JSON.parse(JSON.stringify({
          providerType: entry.type,
          models: entry.models,
        })))
        if (res?.success && Array.isArray(res.models)) {
          next[providerId] = { ...entry, models: res.models }
          changed = true
        }
      } catch (err) {
        console.warn('[models] catalog enrich failed', providerId, err)
      }
    }
    if (changed) {
      providerModels.value = next
      await persistToDisk()
    }
  }

  async function persistToDisk() {
    if (!window.electronAPI?.saveModelCache) return
    await window.electronAPI.saveModelCache(JSON.parse(JSON.stringify(providerModels.value)))
  }

  // ── Provider lookup helpers ─────────────────────────────────────────────

  function _getProviderConfig(providerIdOrType) {
    const providers = configStore.config.providers || []
    return providers.find(p => p.id === providerIdOrType || p.type === providerIdOrType) || null
  }

  /** Find all provider instance IDs that match a given type */
  function _getProviderIdsByType(type) {
    const providers = configStore.config.providers || []
    return providers.filter(p => p.type === type).map(p => p.id)
  }

  /** Resolve a providerIdOrType to actual provider instance ID */
  function _resolveProviderId(providerIdOrType) {
    const providers = configStore.config.providers || []
    // Direct ID match
    const byId = providers.find(p => p.id === providerIdOrType)
    if (byId) return byId.id
    // Type match — return first match
    const byType = providers.find(p => p.type === providerIdOrType)
    if (byType) return byType.id
    return providerIdOrType
  }

  /** The models an external tool offers, asked from the tool itself. */
  async function _fetchToolModels(provider) {
    const probe = window.electronAPI?.external?.probe
    if (!probe) return false
    loadingProviders.value = { ...loadingProviders.value, [provider.id]: true }
    try {
      const result = await probe(externalTool(provider.type).id, { executablePath: provider.settings?.executablePath || '' })
      if (!result?.success) return false
      providerModels.value = {
        ...providerModels.value,
        [provider.id]: { type: provider.type, models: result.models || [], updatedAt: new Date().toISOString() },
      }
      await persistToDisk()
      return true
    } catch (err) {
      console.warn('[models] tool model list failed', provider.type, err)
      return false
    } finally {
      loadingProviders.value = { ...loadingProviders.value, [provider.id]: false }
    }
  }

  // ── Fetch models for a provider ─────────────────────────────────────────

  async function fetchModelsForProvider(providerId) {
    const provider = _getProviderConfig(providerId)
    if (!provider) return false
    if (externalTool(provider.type)) return _fetchToolModels(provider)
    // Ollama runs locally and requires no API key; every other provider does.
    if (provider.type !== 'ollama' && provider.type !== 'claude_subscription' && !provider.apiKey) return false

    const resolvedId = provider.id
    const type = provider.type
    loadingProviders.value = { ...loadingProviders.value, [resolvedId]: true }

    try {
      let models = []

      if (type === 'claude_subscription') {
        const result = await window.electronAPI?.claudeSubscriptionListModels?.({ providerId: resolvedId })
        if (!result?.success) {
          providerModels.value = { ...providerModels.value, [resolvedId]: { type, models: [] } }
          modelFetchErrors.value = { ...modelFetchErrors.value, [resolvedId]: result?.error || 'Unable to load models' }
          await persistToDisk()
          return false
        }
        modelFetchErrors.value = { ...modelFetchErrors.value, [resolvedId]: '' }
        models = result.models
      } else if (type === 'openai_chatgpt') {
        if (!window.electronAPI?.chatgpt) return false
        const result = await window.electronAPI.chatgpt.listModels({ providerId: resolvedId })
        if (!result.success) return false
        models = result.models
      } else if (type === 'openrouter') {
        if (!window.electronAPI?.fetchOpenRouterModels) return false
        const result = await window.electronAPI.fetchOpenRouterModels({
          apiKey: provider.apiKey, baseURL: provider.baseURL,
        })
        if (!result.success) return false
        models = result.models

      } else if (type === 'openai_official' || type === 'openai') {
        if (!window.electronAPI?.fetchOpenAIModels) return false
        const result = await window.electronAPI.fetchOpenAIModels({
          apiKey: provider.apiKey, baseURL: provider.baseURL, type,
        })
        if (!result.success) return false
        models = result.models

      } else if (type === 'deepseek') {
        if (!provider.baseURL) return false
        const baseURL = provider.baseURL.replace(/\/+$/, '')
        const resp = await fetch(`${baseURL}/v1/models`, {
          headers: { 'Authorization': `Bearer ${provider.apiKey}`, 'Accept': 'application/json' }
        })
        if (!resp.ok) return false
        const data = await resp.json()
        models = (data.data || []).map(m => ({
          id: m.id, name: m.id, context_length: m.context_length || null,
        }))

      } else if (type === 'google') {
        if (!window.electronAPI?.fetchGoogleModels) return false
        const result = await window.electronAPI.fetchGoogleModels({ apiKey: provider.apiKey })
        if (!result.success) return false
        models = result.models

      } else if (type === 'minimax') {
        // MiniMax uses proxy path + x-api-key header
        if (!window.electronAPI?.fetchOpenAIModels || !provider.baseURL) return false
        const result = await window.electronAPI.fetchOpenAIModels({
          apiKey: provider.apiKey, baseURL: provider.baseURL, type: 'minimax',
        })
        if (!result.success) return false
        models = result.models

      } else if (type === 'qwen' || type === 'glm') {
        // OpenAI-compatible providers — fall back to preset defaultBaseURL if user left it blank
        const preset = configStore.PROVIDER_PRESETS?.[type]
        const baseURL = provider.baseURL || preset?.defaultBaseURL
        if (!window.electronAPI?.fetchOpenAIModels || !baseURL) return false
        const result = await window.electronAPI.fetchOpenAIModels({
          apiKey: provider.apiKey, baseURL, type: 'openai',
        })
        if (!result.success) return false
        models = result.models

      } else if (type === 'ollama') {
        // Ollama exposes OpenAI-compatible /v1/models. No auth — apiKey can be empty.
        const preset = configStore.PROVIDER_PRESETS?.[type]
        const baseURL = provider.baseURL || preset?.defaultBaseURL
        if (!window.electronAPI?.fetchOpenAIModels || !baseURL) return false
        const result = await window.electronAPI.fetchOpenAIModels({
          apiKey: provider.apiKey || '', baseURL, type: 'openai',
        })
        if (!result.success) return false
        models = result.models

      } else if (type === 'custom') {
        // Custom providers use direct endpoint (base/models) + Bearer auth
        if (!window.electronAPI?.fetchOpenAIModels || !provider.baseURL) return false
        const result = await window.electronAPI.fetchOpenAIModels({
          apiKey: provider.apiKey, baseURL: provider.baseURL, type: 'custom',
        })
        if (!result.success) return false
        models = result.models
      }
      // Anthropic: no API fetch, handled by getModelsForProvider computed path

      // Merge context_length from existing cache (preserve AI-enriched values)
      const existing = providerModels.value[resolvedId]?.models || []
      const existingMap = {}
      for (const m of existing) {
        if (m.context_length) existingMap[m.id] = m.context_length
      }
      for (const m of models) {
        if (!m.context_length && existingMap[m.id]) {
          m.context_length = existingMap[m.id]
        }
      }

      // Fill in missing context_length / max_output_tokens from the bundled litellm catalog
      if (type !== 'claude_subscription' && window.electronAPI?.enrichModelsFromCatalog) {
        try {
          const res = await window.electronAPI.enrichModelsFromCatalog({ providerType: type, models })
          if (res?.success && Array.isArray(res.models)) models = res.models
        } catch (err) {
          console.warn('[models] catalog enrich after fetch failed', err)
        }
      }

      providerModels.value = {
        ...providerModels.value,
        [resolvedId]: { type, models, updatedAt: new Date().toISOString() },
      }
      await persistToDisk()
      return true
    } catch (err) {
      if (provider.type === 'claude_subscription') {
        providerModels.value = { ...providerModels.value, [resolvedId]: { type, models: [] } }
        modelFetchErrors.value = { ...modelFetchErrors.value, [resolvedId]: err.message }
      }
      console.error(`Failed to fetch models for ${providerId}:`, err)
      return false
    } finally {
      const next = { ...loadingProviders.value }
      delete next[provider.id]
      loadingProviders.value = next
    }
  }

  // ── AI context window enrichment ────────────────────────────────────────

  async function enrichContextWindows(providerId) {
    const resolvedId = _resolveProviderId(providerId)
    const entry = providerModels.value[resolvedId]
    if (!entry?.models?.length) return { success: false, error: 'No models to enrich' }

    const missingIds = entry.models.filter(m => !m.context_length).map(m => m.id)
    if (missingIds.length === 0) return { success: true } // all already have context_length

    enrichingProviders.value = { ...enrichingProviders.value, [resolvedId]: true }
    try {
      if (!window.electronAPI?.enrichModelContext) {
        return { success: false, error: 'IPC not available' }
      }
      const result = await window.electronAPI.enrichModelContext({ modelIds: missingIds })
      if (!result.success) {
        console.error('AI enrich failed:', result.error)
        return { success: false, error: result.error || 'AI enrich failed' }
      }

      // Merge enriched context_length values
      const enrichMap = {}
      for (const e of result.enriched) {
        if (e.id && e.context_length) enrichMap[e.id] = e.context_length
      }
      const updatedModels = entry.models.map(m => {
        if (!m.context_length && enrichMap[m.id]) {
          return { ...m, context_length: enrichMap[m.id], contextSource: 'ai' }
        }
        return m
      })
      providerModels.value = {
        ...providerModels.value,
        [resolvedId]: { ...entry, models: updatedModels, updatedAt: new Date().toISOString() },
      }
      await persistToDisk()
      return { success: true }
    } catch (err) {
      console.error('AI enrich error:', err)
      return { success: false, error: err.message || 'Unknown error' }
    } finally {
      const next = { ...enrichingProviders.value }
      delete next[resolvedId]
      enrichingProviders.value = next
    }
  }

  // ── Accessors ───────────────────────────────────────────────────────────

  /**
   * Get models for a provider by instance ID or type.
   * For Anthropic, returns computed models from config (no API fetch).
   */
  function getModelsForProvider(providerIdOrType) {
    // Anthropic: derive from config
    const provider = _getProviderConfig(providerIdOrType)
    if (provider?.type === 'anthropic' || providerIdOrType === 'anthropic') {
      return _getAnthropicModels(provider)
    }
    // Lookup by instance ID first
    if (providerModels.value[providerIdOrType]) {
      return providerModels.value[providerIdOrType].models || []
    }
    // Lookup by type — return first matching instance's models
    const ids = _getProviderIdsByType(providerIdOrType)
    for (const id of ids) {
      if (providerModels.value[id]?.models?.length) {
        return providerModels.value[id].models
      }
    }
    return []
  }

  function _getAnthropicModels(provider) {
    if (!provider) {
      const providers = configStore.config.providers || []
      provider = providers.find(p => p.type === 'anthropic')
    }
    if (!provider) return []
    const models = []
    if (provider.model) models.push({ id: provider.model, name: 'Sonnet', context_length: 1000000 })
    if (provider.settings?.opusModel) models.push({ id: provider.settings.opusModel, name: 'Opus', context_length: 1000000 })
    if (provider.settings?.haikuModel) models.push({ id: provider.settings.haikuModel, name: 'Haiku', context_length: 200000 })
    return models
  }

  function isLoading(providerIdOrType) {
    if (loadingProviders.value[providerIdOrType]) return true
    const ids = _getProviderIdsByType(providerIdOrType)
    return ids.some(id => loadingProviders.value[id])
  }

  function isEnriching(providerIdOrType) {
    if (enrichingProviders.value[providerIdOrType]) return true
    const ids = _getProviderIdsByType(providerIdOrType)
    return ids.some(id => enrichingProviders.value[id])
  }

  function isCached(providerIdOrType) {
    // Anthropic is always "cached" (derived from config)
    const provider = _getProviderConfig(providerIdOrType)
    if (provider?.type === 'anthropic' || providerIdOrType === 'anthropic') return true
    if (providerModels.value[providerIdOrType]?.models?.length) return true
    const ids = _getProviderIdsByType(providerIdOrType)
    return ids.some(id => providerModels.value[id]?.models?.length)
  }

  function hasMissingContext(providerIdOrType) {
    const models = getModelsForProvider(providerIdOrType)
    return models.some(m => !m.context_length)
  }

  /** Returns { modelId: context_length } for all cached models.
   * User overrides in provider.modelSettings[modelId].contextWindow always win. */
  function getAllContextWindows({ excludeChatgptPlan = false } = {}) {
    const map = {}
    // All cached provider instances
    for (const entry of Object.values(providerModels.value)) {
      if (excludeChatgptPlan && entry.type === 'openai_chatgpt') continue
      for (const m of entry.models || []) {
        if (m.id && m.context_length) map[m.id] = m.context_length
      }
    }
    // Anthropic (from config)
    for (const m of _getAnthropicModels()) {
      if (m.id && m.context_length) map[m.id] = m.context_length
    }
    // Apply user overrides from config.providers[].modelSettings.<modelId>.contextWindow
    for (const provider of (configStore.config.providers || [])) {
      if (excludeChatgptPlan && provider.type === 'openai_chatgpt') continue
      const settings = provider.modelSettings || {}
      for (const [modelId, s] of Object.entries(settings)) {
        if (s?.contextWindow && Number(s.contextWindow) > 0) {
          map[modelId] = Number(s.contextWindow)
        }
      }
    }
    return map
  }

  function getChatgptContextWindows() {
    const windows = {}
    for (const provider of configStore.config.providers || []) {
      if (provider.type !== 'openai_chatgpt') continue
      const entries = Object.fromEntries(getModelsForProvider(provider.id)
        .filter(model => model.context_length > 0)
        .map(model => [model.id, Number(model.context_length)]))
      for (const [model, settings] of Object.entries(provider.modelSettings || {})) {
        if (Number(settings?.contextWindow) > 0) entries[model] = Number(settings.contextWindow)
      }
      windows[provider.id] = entries
    }
    return windows
  }

  /** Returns the source of context_length for a given modelId:
   *  'override' (user-set in config), 'api' (provider API), 'catalog' (litellm enrichment),
   *  or null when the model's window is unknown.
   *  Used by the chat UI to show a red "!" badge next to the compact button. */
  function getContextSource(modelId, { excludeChatgptPlan = false } = {}) {
    if (!modelId) return null
    // 1. User override always wins
    for (const provider of (configStore.config.providers || [])) {
      if (excludeChatgptPlan && provider.type === 'openai_chatgpt') continue
      const s = provider.modelSettings?.[modelId]
      if (s?.contextWindow && Number(s.contextWindow) > 0) return 'override'
    }
    // 2. Cached provider entries — contextSource was tagged at enrich time ('api' or 'catalog')
    for (const entry of Object.values(providerModels.value)) {
      if (excludeChatgptPlan && entry.type === 'openai_chatgpt') continue
      for (const m of (entry.models || [])) {
        if (m.id === modelId && m.context_length) return m.contextSource || 'api'
      }
    }
    // 3. Anthropic hardcoded fallback counts as 'catalog' — we know the window
    for (const m of _getAnthropicModels()) {
      if (m.id === modelId && m.context_length) return 'catalog'
    }
    return null
  }

  /** Returns { modelId: max_output_tokens } for cached models that have the field (e.g. Google) */
  function getAllMaxOutputTokens() {
    const map = {}
    for (const entry of Object.values(providerModels.value)) {
      for (const m of (entry.models || [])) {
        if (m.id && m.max_output_tokens) map[m.id] = m.max_output_tokens
      }
    }
    return map
  }

  return {
    providerModels,
    modelFetchErrors,
    loadingProviders,
    enrichingProviders,
    // Lifecycle
    loadFromDisk,
    persistToDisk,
    fetchModelsForProvider,
    enrichContextWindows,
    // Accessors
    getModelsForProvider,
    isLoading,
    isEnriching,
    isCached,
    hasMissingContext,
    getAllContextWindows,
    getChatgptContextWindows,
    getContextSource,
    getAllMaxOutputTokens,
  }
})
