'use strict'

/** Observe real bridge executions without changing their arguments, results or permissions. */
function observeExternalTools(modules, calls, exposures = []) {
  const restores = []
  for (const [module, method] of modules) {
    const original = module[method]
    module[method] = options => {
      const tools = original(options)
      exposures.push({ agentId: options.agentId, tools: tools.map(tool => tool.name) })
      return tools.map(tool => ({
      ...tool,
      execute: async (id, args, signal) => {
        calls.push({ tool: `bridge:${tool.name}`, method: 'MCP', body: args, agentId: options.agentId })
        return tool.execute(id, args, signal)
      },
      }))
    }
    restores.push(() => { module[method] = original })
  }
  return () => restores.forEach(restore => restore())
}

module.exports = { observeExternalTools }
