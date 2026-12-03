/**
 * IPC handlers for LLM model fetching and persistent model cache.
 * Channels: openrouter:fetch-models, openai:fetch-models, google:fetch-models,
 *           models:load-cache, models:save-cache, models:enrich-context
 */
const { ipcMain } = require('electron')
const { logger } = require('../logger')
const ds = require('../lib/dataStore')

function register() {
  const p = () => ds.paths()

  // ── Persistent model cache ─────────────────────────────────────────────
  ipcMain.handle('models:load-cache', async () => {
    return ds.readJSON(p().PROVIDER_MODELS_FILE, {})
  })

  ipcMain.handle('models:save-cache', async (_, data) => {
    ds.writeJSON(p().PROVIDER_MODELS_FILE, data)
    return true
  })

  // ── AI context window enrichment ───────────────────────────────────────
  ipcMain.handle('models:enrich-context', async (_, { modelIds }) => {
    // Read config to get utility model
    const config = ds.readJSON(p().CONFIG_FILE, {})
    const um = config.utilityModel
    if (!um?.provider || !um?.model) {
      return { success: false, error: 'Utility model not configured' }
    }
    const { externalUtility, runExternalUtility } = require('../agent/modelTasks/utility')
    const external = externalUtility(config)
    const provider = (config.providers || []).find(p => p.type === um.provider || p.id === um.provider)
    if (!external && !provider?.apiKey) {
      return { success: false, error: 'Utility model provider missing API key' }
    }

    const prompt = `For each model ID below, return its maximum context window size in tokens.
Return ONLY a JSON array, no explanation. Format: [{"id": "model-id", "context_length": 128000}]
If you don't know the exact value, give your best estimate. If the model is not a chat/completion model (e.g. dall-e, whisper, tts, embedding), set context_length to null.

Model IDs:
${modelIds.join('\n')}`

    // Detect errors that indicate max_tokens was too large for the utility model,
    // so we can retry with a smaller limit (e.g. "max_tokens is too large",
    // "must be less than", status 400 with range_error/invalid_request_error).
    const isMaxTokensError = (err) => {
      const msg = String(err?.message || '').toLowerCase()
      if (err?.status !== 400 && err?.statusCode !== 400) {
        // Some providers return 422 or include no status on the error object
        if (!/max[_ ]?tokens|max[_ ]?completion|output.*(exceed|too large|too many|limit)|must be (less|smaller) than/i.test(msg)) return false
      }
      return /max[_ ]?tokens|max[_ ]?completion|output.*(exceed|too large|too many|limit)|must be (less|smaller) than|range[_ ]?error/i.test(msg)
    }

    const callOnce = async (maxTokens) => {
      if (external) return runExternalUtility(config, { prompt, jsonMode: true })
      const isOpenAI = um.provider !== 'anthropic' && um.provider !== 'openrouter' && um.provider !== 'google'
      if (isOpenAI) {
        const { OpenAIClient } = require('../agent/core/OpenAIClient')
        const oaiClient = new OpenAIClient({
          openaiApiKey: provider.apiKey,
          openaiBaseURL: provider.baseURL.replace(/\/+$/, ''),
          customModel: um.model,
          _resolvedProvider: 'openai',
          defaultProvider: 'openai',
          _scenario: 'fetch-models',
          ...(um.provider !== 'openai' ? { _directAuth: true } : {}),
          provider: { type: um.provider },
        })
        const response = await oaiClient.getClient().chat.completions.create({
          model: um.model,
          ...oaiClient.tokenLimit(maxTokens),
          messages: [{ role: 'user', content: prompt }],
        })
        return response.choices?.[0]?.message?.content || ''
      }
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const client = new AnthropicClient({
        apiKey: provider.apiKey,
        baseURL: provider.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _scenario: 'fetch-models',
      }).getClient()
      const response = await client.messages.create({
        model: um.model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      })
      return response.content.filter(b => b.type === 'text').map(b => b.text).join('')
    }

    // Retry ladder: halve max_tokens on "max_tokens too large" errors.
    const ladder = [4096, 2048, 1024, 512]
    let resultText = ''
    let lastErr = null
    for (let i = 0; i < ladder.length; i++) {
      try {
        resultText = await callOnce(ladder[i])
        if (i > 0) logger.info('models:enrich-context retry succeeded', { maxTokens: ladder[i] })
        lastErr = null
        break
      } catch (err) {
        lastErr = err
        if (i < ladder.length - 1 && isMaxTokensError(err)) {
          logger.warn(`models:enrich-context max_tokens=${ladder[i]} too large, retrying with ${ladder[i + 1]}`, err.message)
          continue
        }
        break
      }
    }
    if (lastErr) {
      logger.error('models:enrich-context error', lastErr.message)
      return { success: false, error: lastErr.message }
    }

    try {
      const jsonMatch = resultText.match(/\[[\s\S]*\]/)
      if (!jsonMatch) {
        const preview = (resultText || '').trim().slice(0, 200)
        return { success: false, error: `Could not parse AI response${preview ? ': ' + preview : ''}` }
      }
      const enriched = JSON.parse(jsonMatch[0])
      logger.info('models:enrich-context', { count: enriched.length })
      return { success: true, enriched }
    } catch (err) {
      logger.error('models:enrich-context parse error', err.message)
      return { success: false, error: err.message }
    }
  })

  const { enrichModelsFromCatalog } = require('../agent/modelDefaults')

  // ── OpenRouter fetch ───────────────────────────────────────────────────
  ipcMain.handle('openrouter:fetch-models', async (_, { apiKey, baseURL }) => {
    if (!baseURL) return { success: false, error: 'OpenRouter baseURL not configured', models: [] }
    const url = baseURL.replace(/\/+$/, '') + '/v1/models'
    try {
      const https = require('https')
      const http = require('http')
      const fetcher = url.startsWith('https') ? https : http
      const data = await new Promise((resolve, reject) => {
        const req = fetcher.get(url, {
          headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          timeout: 15000
        }, (res) => {
          let body = ''
          res.on('data', chunk => { body += chunk })
          res.on('end', () => {
            if (res.statusCode >= 400) reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`))
            else { try { resolve(JSON.parse(body)) } catch (e) { reject(new Error('Invalid JSON response')) } }
          })
        })
        req.on('error', reject)
        req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')) })
      })
      const models = (data.data || []).map(m => ({ id: m.id, name: m.name || m.id, context_length: m.context_length, pricing: m.pricing }))
      enrichModelsFromCatalog('openrouter', models, ds.paths().DATA_DIR)

      return { success: true, models }
    } catch (err) {
      logger.error('openrouter:fetch-models error', err.message)
      return { success: false, error: err.message, models: [] }
    }
  })

  // ── OpenAI fetch (official + compatible) ────────────────────────────────
  ipcMain.handle('openai:fetch-models', async (_, { apiKey, baseURL, type }) => {
    if (!baseURL) return { success: false, error: 'OpenAI baseURL not configured', models: [] }
    const base = baseURL.replace(/\/+$/, '')
    const isMinimax = type === 'minimax'
    const url = isMinimax ? base + '/proxy/openai/v1/models' : base + '/models'
    const headers = isMinimax
      ? { 'x-api-key': apiKey, 'Content-Type': 'application/json' }
      : { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
    try {
      const https = require('https')
      const http = require('http')
      const fetcher = url.startsWith('https') ? https : http
      const data = await new Promise((resolve, reject) => {
        const req = fetcher.get(url, {
          headers,
          timeout: 15000
        }, (res) => {
          let body = ''
          res.on('data', chunk => { body += chunk })
          res.on('end', () => {
            if (res.statusCode >= 400) reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`))
            else { try { resolve(JSON.parse(body)) } catch (e) { reject(new Error('Invalid JSON response')) } }
          })
        })
        req.on('error', reject)
        req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')) })
      })
      const models = (data.data || []).map(m => ({ id: m.id, name: m.name || m.id, context_length: m.context_length || null }))
      enrichModelsFromCatalog(type, models, ds.paths().DATA_DIR)

      return { success: true, models }
    } catch (err) {
      logger.error('openai:fetch-models error', err.message)
      return { success: false, error: err.message, models: [] }
    }
  })

  // ── Anthropic fetch ────────────────────────────────────────────────────
  ipcMain.handle('anthropic:fetch-models', async (_, { apiKey, baseURL }) => {
    if (!apiKey) return { success: false, error: 'Anthropic API key not configured', models: [] }
    if (!baseURL) return { success: false, error: 'Anthropic baseURL not configured', models: [] }
    const url = baseURL.replace(/\/+$/, '') + '/v1/models'
    try {
      const https = require('https')
      const http = require('http')
      const fetcher = url.startsWith('https') ? https : http
      const data = await new Promise((resolve, reject) => {
        const req = fetcher.get(url, {
          headers: {
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }, (res) => {
          let body = ''
          res.on('data', chunk => { body += chunk })
          res.on('end', () => {
            if (res.statusCode >= 400) reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`))
            else { try { resolve(JSON.parse(body)) } catch (e) { reject(new Error('Invalid JSON response')) } }
          })
        })
        req.on('error', reject)
        req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')) })
      })
      const models = (data.data || []).map(m => ({
        id: m.id,
        name: m.display_name || m.id,
        created_at: m.created_at || null,
      }))
      enrichModelsFromCatalog('anthropic', models, ds.paths().DATA_DIR)
      return { success: true, models }
    } catch (err) {
      logger.error('anthropic:fetch-models error', err.message)
      return { success: false, error: err.message, models: [] }
    }
  })

  // ── Google fetch ────────────────────────────────────────────────────────
  ipcMain.handle('google:fetch-models', async (_, { apiKey }) => {
    if (!apiKey) return { success: false, error: 'Google API key not configured', models: [] }
    try {
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`)
      if (!resp.ok) {
        const errText = await resp.text()
        return { success: false, error: `HTTP ${resp.status}: ${errText}`, models: [] }
      }
      const data = await resp.json()
      const models = (data.models || []).map(m => ({ id: m.name.replace('models/', ''), name: m.displayName || m.name.replace('models/', ''), context_length: m.inputTokenLimit || null, max_output_tokens: m.outputTokenLimit || null }))
      enrichModelsFromCatalog('google', models, ds.paths().DATA_DIR)

      return { success: true, models }
    } catch (err) {
      logger.error('google:fetch-models error', err.message)
      return { success: false, error: err.message, models: [] }
    }
  })

  // ── Model defaults lookup (powered by LiteLLM catalog) ──────────────
  ipcMain.handle('models:get-default-max-output-tokens', async (_, modelId) => {
    const { lookupModelMaxOutputTokensDetailed } = require('../agent/modelDefaults')
    return lookupModelMaxOutputTokensDetailed(modelId, ds.paths().DATA_DIR)
  })

  ipcMain.handle('models:get-all-default-max-output-tokens', async () => {
    const { getAllDefaults, FALLBACK_MAX_OUTPUT_TOKENS } = require('../agent/modelDefaults')
    return { table: getAllDefaults(ds.paths().DATA_DIR), fallback: FALLBACK_MAX_OUTPUT_TOKENS }
  })

  // Full chat-model catalog for UI pickers (edit-limits modal search).
  ipcMain.handle('models:get-catalog-entries', async () => {
    const { getAllChatModelEntries } = require('../agent/modelDefaults')
    return { entries: getAllChatModelEntries(ds.paths().DATA_DIR) }
  })

  ipcMain.handle('models:recommend', async (_, { providerType, modelIds }) => {
    const { recommendModel } = require('../agent/modelDefaults')
    return recommendModel(providerType, modelIds, ds.paths().DATA_DIR)
  })

  // Enrich a list of already-fetched models with context_length / max_output_tokens from the litellm catalog.
  ipcMain.handle('models:enrich-from-catalog', async (_, { providerType, models }) => {
    const enriched = JSON.parse(JSON.stringify(models || []))
    enrichModelsFromCatalog(providerType, enriched, ds.paths().DATA_DIR)
    return { success: true, models: enriched }
  })
}

module.exports = { register }
