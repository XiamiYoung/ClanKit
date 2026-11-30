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

/** "Claude Code / haiku" for an external agent, used where builtin agents show provider and model. */
export const externalModelLabel = agent => [externalToolName(agent?.runtime), agent?.runtimeModel].filter(Boolean).join(' / ')

/** Whether none, some or all of these chat members are driven by an external tool. */
export function runtimeMix(memberIds, getAgent) {
  const external = memberIds.filter(id => isExternalAgent(getAgent(id))).length
  if (!external) return 'none'
  return external === memberIds.length ? 'all' : 'mixed'
}
