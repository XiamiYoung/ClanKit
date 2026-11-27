/**
 * Registers the production agent IPC handlers without a window, so the driver can call them the way
 * the renderer does.
 */
function registerAgentHandlers({ ipcMain, agentModule }) {
  const handlers = new Map()
  const original = ipcMain.handle
  ipcMain.handle = (channel, handler) => { handlers.set(channel, handler) }
  try {
    agentModule.register()
  } finally {
    ipcMain.handle = original
  }
  return {
    /** `rest` carries extra handler arguments, as in agent:permission-response. */
    async invoke(channel, payload, onSend = () => {}, ...rest) {
      const handler = handlers.get(channel)
      if (!handler) throw new Error(`No handler registered for ${channel}`)
      const event = { sender: { isDestroyed: () => false, send: (name, data) => onSend(name, data) } }
      return handler(event, payload, ...rest)
    },
  }
}

module.exports = { registerAgentHandlers }
