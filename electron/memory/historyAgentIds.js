'use strict'

/** Participants whose shared chat should be indexed for history search. */
function historyAgentIds({ groupAgentIds = [], participants = [], systemAgentId } = {}) {
  const group = Array.isArray(groupAgentIds) && groupAgentIds.length
    ? groupAgentIds : (participants || []).filter(p => p?.type === 'system').map(p => p.id)
  return [...new Set((group.length ? group : [systemAgentId]).filter(Boolean))]
}

module.exports = { historyAgentIds }
