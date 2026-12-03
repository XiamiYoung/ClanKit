import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { registerAgentHandlers } = require('../driver/ipcHarness.cjs')

describe('registerAgentHandlers', () => {
  const original = vi.fn()
  const ipcMain = { handle: original }
  const agentModule = {
    register: () => ipcMain.handle('agent:send-message', async (event, payload) => {
      if (!event.sender.isDestroyed()) event.sender.send('agent:chunk', { chatId: payload.chatId })
      return { success: true }
    }),
  }

  it('captures handlers and routes chunks, then restores ipcMain.handle', async () => {
    const ipc = registerAgentHandlers({ ipcMain, agentModule })
    expect(ipcMain.handle).toBe(original)
    expect(original).not.toHaveBeenCalled()
    const sent = []
    await expect(ipc.invoke('agent:send-message', { chatId: 'c' }, (name, data) => sent.push([name, data]))).resolves.toEqual({ success: true })
    expect(sent).toEqual([['agent:chunk', { chatId: 'c' }]])
  })

  it('throws on an unknown channel', async () => {
    const ipc = registerAgentHandlers({ ipcMain, agentModule })
    await expect(ipc.invoke('agent:nope', {})).rejects.toThrow('No handler')
  })
})
