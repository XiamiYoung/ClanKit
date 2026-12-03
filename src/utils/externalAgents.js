/** Agents whose provider is an external tool (Claude Code, Codex), as the window sees them. */
import { useConfigStore } from '../stores/config'

// sourceTypes mirrors electron/agent/external/providerRoute.js, which enforces it.
export const EXTERNAL_TOOLS = [
  { type: 'claude_code', id: 'claude-code', name: 'Claude Code', sourceTypes: ['anthropic'] },
  { type: 'codex', id: 'codex', name: 'Codex', sourceTypes: ['openai', 'openai_official', 'custom'] },
]

export const externalTool = providerType => EXTERNAL_TOOLS.find(tool => tool.type === providerType) || null
export const isExternalProviderType = providerType => !!externalTool(providerType)

function toolOf(agent) {
  if (!agent?.providerId) return null
  const providers = useConfigStore().config?.providers || []
  const provider = providers.find(entry => entry.id === agent.providerId || entry.type === agent.providerId)
  return externalTool(provider?.type)
}

export const isExternalAgent = agent => !!toolOf(agent)

export function chatHasExternalAgent(chat, agentsStore) {
  if (!chat) return false
  const ids = chat.groupAgentIds?.length ? chat.groupAgentIds : [chat.systemAgentId || agentsStore.defaultSystemAgent?.id]
  return ids.some(id => id && isExternalAgent(agentsStore.getAgentById(id)))
}

/** Show the external tool and an explicitly selected model, when present. */
export const externalModelLabel = agent => [toolOf(agent)?.name, agent?.modelId].filter(Boolean).join(' / ')

/** Whether none, some or all of these chat members are driven by an external tool. */
export function runtimeMix(memberIds, getAgent) {
  const external = memberIds.filter(id => isExternalAgent(getAgent(id))).length
  if (!external) return 'none'
  return external === memberIds.length ? 'all' : 'mixed'
}
