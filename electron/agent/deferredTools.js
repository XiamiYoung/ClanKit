// Configuration tools are long to describe and rarely used, so their definitions are sent only once the
// skill that documents them has been loaded in the chat. They stay registered, so they can always run.
const ADMIN_SKILL_ID = 'clankit-config-admin'
const ADMIN_TOOLS = new Set(['manage_agents', 'manage_tasks', 'manage_tools', 'manage_mcp', 'manage_knowledge', 'knowledge_manage'])

/**
 * The tool definitions to send in the next request. Unlocked tools go last, so the part of the list the
 * provider has already cached does not change.
 * @param {{loadable: boolean, loaded: boolean, hasKnowledge: boolean}} state
 *   loadable: the agent can load the skill; without that nothing is held back.
 *   hasKnowledge: an agent with knowledge bases can always search them.
 */
function visibleTools(tools, { loadable, loaded, hasKnowledge }) {
  if (!loadable) return tools
  const held = tool => ADMIN_TOOLS.has(tool.name) && !(hasKnowledge && tool.name === 'knowledge_manage')
  const base = tools.filter(tool => !held(tool))
  return loaded ? [...base, ...tools.filter(held)] : base
}

/** True when the skill was carried into this turn: loaded skills are replayed as the first message. */
function skillLoadedEarlier(messages, skillId) {
  const first = messages?.[0]
  return first?.role === 'user' && typeof first.content === 'string' &&
    first.content.startsWith('[SKILL: ') && first.content.includes(`[SKILL: ${skillId}]`)
}

module.exports = { ADMIN_SKILL_ID, ADMIN_TOOLS, visibleTools, skillLoadedEarlier }
