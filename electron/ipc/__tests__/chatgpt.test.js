import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const { createHandlers } = createRequire(import.meta.url)('../chatgpt')
describe('ChatGPT IPC handlers', () => {
  it('lists only visible models using the stored resource', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ models: [{ slug: 'visible', display_name: 'Visible', visibility: 'list', context_window: 100 }, { slug: 'hidden', visibility: 'hidden' }] }) }))
    const handlers = createHandlers({ auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) }, fetch, openExternal: vi.fn() })
    expect(await handlers.listModels({ providerId: 'p' })).toEqual({ success: true, models: [{ id: 'visible', name: 'Visible', context_length: 100 }] })
    expect(fetch.mock.calls[0][0]).toBe('https://example.test/v1/models')
  })
  it('does not open the browser when copying a sign-in link', async () => {
    const openExternal = vi.fn()
    const handlers = createHandlers({ auth: { startLogin: async () => ({ url: 'https://example.test', completion: Promise.resolve() }) }, fetch: vi.fn(), openExternal })
    expect((await handlers.loginStart({ providerId: 'p', openBrowser: false })).success).toBe(true)
    expect(openExternal).not.toHaveBeenCalled()
  })
})
