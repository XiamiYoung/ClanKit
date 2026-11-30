const { ERROR_CODES } = require('../agent/claudeSubscription/constants')

function createHandlers({ readConfig, runPreflight, listModels, runTestMessage }) {
  const pending = new Set()
  function getProvider(providerId) {
    const provider = (readConfig().providers || []).find(p => p.id === providerId && p.type === 'claude_subscription')
    if (!provider) throw Object.assign(new Error('Subscription provider not found'), { code: ERROR_CODES.NOT_PERMITTED })
    return provider
  }
  function failure(error) {
    const code = Object.values(ERROR_CODES).includes(error.code) ? error.code : ERROR_CODES.UNKNOWN
    return { success: false, errorCode: `claude_subscription.${code}`, error: error.message || 'Subscription request failed', resetsAt: error.resetsAt ?? null }
  }
  return {
    async preflight({ providerId } = {}) {
      try {
        const provider = getProvider(providerId)
        const { executablePath, version, subscriptionType } = await runPreflight({ executablePath: provider.settings?.executablePath || '' })
        return { success: true, executablePath, version, subscriptionType }
      } catch (error) { return failure(error) }
    },
    async listModels({ providerId } = {}) {
      try {
        const provider = getProvider(providerId)
        const models = await listModels({ executablePath: provider.settings?.executablePath || '' })
        return { success: true, models: models.map(({ id, name }) => ({ id, name })) }
      } catch (error) { return failure(error) }
    },
    async testMessage({ providerId, model } = {}) {
      try {
        const provider = getProvider(providerId)
        if (pending.has(providerId)) return failure(new Error('Test message already in progress'))
        const selectedModel = model || provider.model
        if (!selectedModel) return failure(new Error('Select a model first'))
        pending.add(providerId)
        try {
          const result = await runTestMessage({ executablePath: provider.settings?.executablePath || '', model: selectedModel })
          return { success: true, model: selectedModel, text: result.text, overage: !!result.overage }
        } finally { pending.delete(providerId) }
      } catch (error) { return failure(error) }
    },
  }
}

function register() {
  const { ipcMain } = require('electron')
  const ds = require('../lib/dataStore')
  const handlers = createHandlers({
    readConfig: () => ds.readJSON(ds.paths().CONFIG_FILE, {}),
    runPreflight: args => require('../agent/claudeSubscription/preflight').runPreflight(args),
    listModels: args => require('../agent/claudeSubscription/preflight').listModels(args),
    runTestMessage: args => require('../agent/claudeSubscription/runTurn').runTestMessage(args),
  })
  for (const [name, channel] of Object.entries({ preflight: 'preflight', listModels: 'list-models', testMessage: 'test-message' })) {
    ipcMain.handle(`claude-subscription:${channel}`, (_, args) => handlers[name](args))
  }
}
module.exports = { createHandlers, register }
