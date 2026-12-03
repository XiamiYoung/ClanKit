const FIELDS = [
  'providerId', 'modelId', 'voiceId', 'requiredToolIds', 'requiredSkillIds',
  'requiredMcpServerIds', 'requiredKnowledgeBaseIds', 'memoryOverride', 'effort',
]

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** An agent with the capabilities one chat assigns to it. */
export const agentInChat = (agent, chat) => (agent ? { ...agent, ...chat?.agentOverrides?.[agent.id] } : null)

/** The model one chat chose for an agent, or null when the chat follows the agent. */
export function chatModelChoice(agent, chat) {
  const override = chat?.agentOverrides?.[agent?.id]
  if (!override?.providerId && !override?.modelId) return null
  const chosen = agentInChat(agent, chat)
  return { providerId: chosen.providerId || null, modelId: chosen.modelId || null }
}

/** The thinking level an agent uses in one chat, or null for the default. */
export function effortInChat(agent, chat) {
  const override = chat?.agentOverrides?.[agent?.id]
  if (override && Object.prototype.hasOwnProperty.call(override, 'effort')) return override.effort || null
  return agent?.externalOptions?.effort || null
}

/** The knowledge bases an agent searches in one chat, or null for none. */
export function knowledgeInChat(agent, chat, configs) {
  const own = Object.prototype.hasOwnProperty.call(chat?.agentOverrides?.[agent?.id] || {}, 'requiredKnowledgeBaseIds')
  // The built-in default agent searches every base until an assignment is chosen for the chat.
  const all = agent?.id === '__default_system__' && agent.isBuiltin && !own
  const ids = agentInChat(agent, chat)?.requiredKnowledgeBaseIds || []
  const entries = Object.entries(configs || {}).filter(([id, cfg]) => (all || ids.includes(id)) && cfg.enabled !== false)
  // An empty list would be read as "no choice made" and search every base.
  return entries.length ? { knowledgeBases: Object.fromEntries(entries) } : null
}

/**
 * What one chat overrides for an agent after an edit in that chat: only what differs from the agent.
 * A field sent as undefined returns to the agent's own value.
 */
export function nextChatAgentOverride(agent, previous, updates) {
  const next = { ...(previous || {}) }
  for (const field of FIELDS) {
    if (!(field in updates)) continue
    const value = updates[field]
    // The thinking effort of an external member is stored with its other tool options.
    const own = (field === 'effort' ? agent.externalOptions?.effort : agent[field]) ?? (Array.isArray(value) ? [] : null)
    if (value === undefined || (field !== 'memoryOverride' && same(value ?? null, own))) delete next[field]
    else next[field] = value
  }
  if (updates.externalOptions) {
    // A switch that was never saved is on.
    const changed = Object.entries(updates.externalOptions)
      .filter(([key, value]) => key !== 'effort' && (value !== false) !== (agent.externalOptions?.[key] !== false))
    if (changed.length) next.externalOptions = Object.fromEntries(changed)
    else delete next.externalOptions
  }
  return next
}
