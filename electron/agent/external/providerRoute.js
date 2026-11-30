/**
 * Pointing an external tool at a model provider configured in ClanKit instead of the tool's own
 * login. The key goes only to that provider's address.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const COMPATIBLE = {
  'claude-code': ['anthropic'],
  codex: ['openai', 'openai_official', 'custom'],
}
const CONFLICTING_ENV = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']

const compatibleProviderTypes = backend => [...(COMPATIBLE[backend] || [])]

const failure = (code, message) => Object.assign(new Error(message), { code })

/** Claude settings files override the environment, so a route set there would silently win. */
function assertNoClaudeOverride(cwd, homeDir, env) {
  const files = [
    path.join(env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude'), 'settings.json'),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(cwd, '.claude', 'settings.local.json'),
  ]
  for (const file of files) {
    let settings
    try { settings = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { continue }
    const keys = CONFLICTING_ENV.filter(key => settings?.env?.[key] !== undefined)
    if (settings?.apiKeyHelper) keys.push('apiKeyHelper')
    if (keys.length) {
      throw failure('provider_conflict', `${file} sets ${keys.join(', ')}, which would override the selected provider. Remove it there, or use Claude Code's own login for this agent.`)
    }
  }
}

/** The address and header ClanKit itself uses for this provider type (see OpenAIClient). */
function openAiEndpoint(type, baseURL, apiKey) {
  if (type === 'openai') return { baseUrl: `${baseURL}/proxy/openai/v1`, headers: { 'x-api-key': apiKey } }
  return { baseUrl: baseURL.endsWith('/v1') ? baseURL : `${baseURL}/v1`, headers: { Authorization: `Bearer ${apiKey}` } }
}

function resolveProviderRoute({ backend, provider, model, cwd, homeDir = os.homedir(), env = process.env }) {
  if (!provider) throw failure('provider_incomplete', 'The selected model provider no longer exists. Choose another model source in the agent settings.')
  const label = provider.name || provider.id
  if (!compatibleProviderTypes(backend).includes(provider.type)) {
    throw failure('provider_incompatible', `The provider "${label}" (${provider.type}) cannot be used by this tool.`)
  }
  if (provider.isActive === false) throw failure('provider_incomplete', `The provider "${label}" is turned off.`)
  const baseURL = (provider.baseURL || '').trim().replace(/\/+$/, '')
  if (!provider.apiKey || !baseURL) throw failure('provider_incomplete', `The provider "${label}" needs both an API key and a base URL.`)
  const selected = model || provider.model || null

  if (backend === 'claude-code') {
    if (!selected) throw failure('provider_incomplete', `Choose a model for the provider "${label}".`)
    assertNoClaudeOverride(cwd, homeDir, env)
    return {
      env: { ANTHROPIC_BASE_URL: baseURL, ANTHROPIC_AUTH_TOKEN: provider.apiKey, ANTHROPIC_MODEL: selected, ANTHROPIC_SMALL_FAST_MODEL: selected },
      setProvider: null,
    }
  }
  return {
    env: selected ? { CODEX_CONFIG: JSON.stringify({ model: selected }) } : {},
    setProvider: { providerId: 'openai', apiType: 'openai', ...openAiEndpoint(provider.type, baseURL, provider.apiKey) },
  }
}

module.exports = { compatibleProviderTypes, resolveProviderRoute }
