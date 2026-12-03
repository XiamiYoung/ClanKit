function createHandlers({ auth, fetch: request, openExternal }) {
  const pending = new Map()
  return {
    async loginStart({ providerId, authBaseURL, resource, openBrowser }) {
      try {
        const login = await auth.startLogin({ providerId, authBaseURL, resource })
        const completion = login.completion.then(() => ({ success: true }), e => ({ success: false, error: e.message }))
        pending.set(providerId, completion)
        if (openBrowser) {
          try { await openExternal(login.url) } catch (e) { auth.cancelLogin(providerId); throw e }
        }
        return { success: true, url: login.url }
      } catch (e) { return { success: false, error: e.message } }
    },
    async loginWait({ providerId }) {
      const task = pending.get(providerId)
      if (!task) return { success: false, error: 'No sign-in in progress' }
      const result = await task
      if (pending.get(providerId) === task) pending.delete(providerId)
      return result.success ? { ...result, ...(await auth.getStatus(providerId)) } : result
    },
    async loginCancel({ providerId }) { auth.cancelLogin(providerId); return { success: true } },
    async logout({ providerId }) { await auth.logout(providerId); return { success: true } },
    async status({ providerId }) { return auth.getStatus(providerId) },
    async listModels({ providerId }) {
      try {
        const { accessToken, resource } = await auth.getAccess(providerId)
        const response = await request(`${resource.replace(/\/+$/, '')}/models`, { headers: { authorization: `Bearer ${accessToken}` } })
        if (!response.ok) return { success: false, error: `Model list request failed (HTTP ${response.status})` }
        const body = await response.json()
        // "ultra" is a mode of Codex's own client: the plan refuses it in a request.
        const efforts = m => (m.supported_reasoning_levels || []).map(level => level.effort || level).filter(level => level !== 'ultra')
        return { success: true, models: (body.models || body.data || []).filter(m => m.visibility === 'list').map(m => ({ id: m.slug, name: m.display_name || m.slug, context_length: m.context_window || null, ...(efforts(m).length ? { efforts: efforts(m) } : {}) })) }
      } catch { return { success: false, error: 'Could not load ChatGPT models. Check your connection and sign-in.' } }
    }
  }
}
function register() {
  const { ipcMain, shell } = require('electron')
  const handlers = createHandlers({ auth: require('../lib/chatgptAuth').getChatgptAuth(), fetch: globalThis.fetch, openExternal: url => shell.openExternal(url) })
  for (const [name, channel] of Object.entries({ loginStart: 'login-start', loginWait: 'login-wait', loginCancel: 'login-cancel', logout: 'logout', status: 'status', listModels: 'list-models' })) ipcMain.handle(`chatgpt:${channel}`, (_, args) => handlers[name](args))
}
module.exports = { createHandlers, register }
