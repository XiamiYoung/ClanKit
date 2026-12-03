const FIELDS = [
  'providerId', 'modelId', 'voiceId', 'requiredToolIds', 'requiredSkillIds',
  'requiredKnowledgeBaseIds', 'requiredMcpServerIds', 'memoryOverride',
]

function applyChatAgentOverrides(agent, overrides) {
  const effective = { ...agent }
  for (const field of FIELDS) {
    if (Object.prototype.hasOwnProperty.call(overrides || {}, field)) effective[field] = overrides[field]
  }
  // Switches are overridden one by one, so the rest keep following the agent.
  if (overrides?.externalOptions) effective.externalOptions = { ...agent.externalOptions, ...overrides.externalOptions }
  if (Object.prototype.hasOwnProperty.call(overrides || {}, 'effort')) effective.externalOptions = { ...effective.externalOptions, effort: overrides.effort }
  return effective
}

module.exports = { applyChatAgentOverrides }
