/** Agents driven by an external tool, as the window sees them. */
export const EXTERNAL_TOOLS = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
]

// Mirrors electron/agent/external/providerRoute.js, which enforces it.
const PROVIDER_TYPES = {
  'claude-code': ['anthropic'],
  codex: ['openai', 'openai_official', 'custom'],
}

export const isExternalRuntime = runtime => EXTERNAL_TOOLS.some(tool => tool.id === runtime)
export const isExternalAgent = agent => isExternalRuntime(agent?.runtime)
export const externalToolName = runtime => EXTERNAL_TOOLS.find(tool => tool.id === runtime)?.name || ''
export const compatibleProviderTypes = runtime => PROVIDER_TYPES[runtime] || []
