const fs = require('fs')
const path = require('path')
const http = require('http')
const nodeCrypto = require('crypto')

const REF_PREFIX = 'chatgpt-oauth:'
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const TERMINAL = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'])
const random = () => nodeCrypto.randomBytes(32).toString('base64url')

function createChatgptAuth({ file, crypto, fetch: request = globalThis.fetch, now = Date.now }) {
  let queue = Promise.resolve()
  const refreshes = new Map()
  const logins = new Map()
  let pendingHostId = null
  const read = () => {
    try { return JSON.parse(fs.readFileSync(file(), 'utf8')) }
    catch (e) { if (e.code === 'ENOENT') return { providers: {} }; throw e }
  }
  const update = fn => {
    const task = queue.then(async () => {
      const data = read()
      data.providers ||= {}
      const result = await fn(data)
      await fs.promises.mkdir(path.dirname(file()), { recursive: true })
      const tmp = `${file()}.${nodeCrypto.randomUUID()}.tmp`
      try { await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 }); await fs.promises.rename(tmp, file()) }
      finally { await fs.promises.rm(tmp, { force: true }) }
      return result
    })
    queue = task.catch(() => {})
    return task
  }
  function decrypt(value) {
    const result = crypto.decryptString(value || '')
    if (!result) throw new Error('ChatGPT sign-in expired. Sign in again in Config.')
    return result
  }
  function encrypt(value) {
    if (!crypto.isAvailable()) throw new Error('OS encryption is unavailable')
    const result = crypto.encryptString(value)
    if (!result || result === value) throw new Error('Failed to encrypt ChatGPT credentials')
    return result
  }
  async function tokenRequest(base, fields) {
    const response = await request(`${base}/api/accounts/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) })
    const body = await response.json()
    if (!response.ok) { const err = new Error(`ChatGPT token request failed (${response.status})`); err.code = body.error; throw err }
    return body
  }
  async function verifyIdToken(token, clientId, nonce, base) {
    const [h, p, s] = (token || '').split('.')
    if (!h || !p || !s) throw new Error('Invalid ID token')
    const header = JSON.parse(Buffer.from(h, 'base64url'))
    const claims = JSON.parse(Buffer.from(p, 'base64url'))
    if (header.alg !== 'RS256') throw new Error('Invalid ID token algorithm')
    const response = await request(`${base}/.well-known/jwks.json`)
    if (!response.ok) throw new Error('Failed to fetch signing keys')
    const key = (await response.json()).keys.find(k => k.kid === header.kid)
    if (!key || !nodeCrypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), nodeCrypto.createPublicKey({ key, format: 'jwk' }), Buffer.from(s, 'base64url'))) throw new Error('Invalid ID token signature')
    if (claims.iss !== 'https://auth.openai.com' || ![].concat(claims.aud).includes(clientId) || !claims.sub || !claims.iat || !(claims.exp > now() / 1000 - 5) || claims.nonce !== nonce) throw new Error('Invalid ID token claims')
    return claims
  }
  function cancelLogin(providerId) { logins.get(providerId)?.cancel() }
  async function startLogin({ providerId, authBaseURL, resource }) {
    if (!providerId || !authBaseURL || !resource) throw new Error('Missing ChatGPT provider configuration')
    if (!crypto.isAvailable()) throw new Error('OS encryption is unavailable')
    cancelLogin(providerId)
    const data = read(), saved = data.providers?.[providerId] || {}
    const hostId = data.hostId || (pendingHostId ||= `urn:uuid:${nodeCrypto.randomUUID()}`)
    const verifier = random(), state = random(), nonce = random()
    let resolve, reject
    const callback = new Promise((a, b) => { resolve = a; reject = b })
    let redirectUri
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, redirectUri)
      if (url.pathname !== '/auth/callback' || url.searchParams.get('state') !== state) { res.writeHead(404).end(); return }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end('You can close this tab and return to ClanKit.')
      resolve(url.searchParams)
    })
    await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes) })
    redirectUri = `http://127.0.0.1:${server.address().port}/auth/callback`
    const params = { client_id: saved.clientId || 'dynamic_agent_client', ...(saved.clientId ? {} : { agent_name_hint: 'ClanKit' }), ext_agent_host_id: hostId, response_type: 'code', redirect_uri: redirectUri, scope: SCOPE, resource, state, nonce, code_challenge_method: 'S256', code_challenge: nodeCrypto.createHash('sha256').update(verifier).digest('base64url') }
    const url = new URL(`${authBaseURL}/api/accounts/authorize`); url.search = new URLSearchParams(params).toString()
    const timer = setTimeout(() => reject(new Error('Authorization timed out')), 600000)
    const login = { cancelled: false, cancel: () => { login.cancelled = true; reject(new Error('Authorization cancelled')) } }
    logins.set(providerId, login)
    const completion = (async () => {
      try {
        const result = await callback
        if (result.get('error')) throw new Error(`Authorization failed: ${result.get('error')}`)
        const issued = result.get('client_id')
        if (saved.clientId && issued && issued !== saved.clientId) throw new Error('Invalid client ID')
        const clientId = saved.clientId || issued
        const code = result.get('code')
        if (!clientId || clientId === 'dynamic_agent_client' || !code) throw new Error('Invalid authorization response')
        const tokens = await tokenRequest(authBaseURL, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri, resource })
        const claims = await verifyIdToken(tokens.id_token, clientId, nonce, authBaseURL)
        if (!String(tokens.scope || '').split(' ').includes('chatgpt.tokens.use.direct')) throw new Error('ChatGPT plan permission was not granted')
        if (!tokens.access_token || !tokens.refresh_token) throw new Error('Authorization returned incomplete credentials')
        if (login.cancelled) throw new Error('Authorization cancelled')
        await update(d => { if (login.cancelled) throw new Error('Authorization cancelled'); d.hostId ||= hostId; d.providers[providerId] = { clientId, authBaseURL, resource, email: claims.email || null, access: encrypt(tokens.access_token), refresh: encrypt(tokens.refresh_token), idToken: encrypt(tokens.id_token), expiresAt: now() + tokens.expires_in * 1000, earliestRefreshAt: Number(tokens.earliest_refresh_at || 0) * 1000 } })
      } finally { clearTimeout(timer); server.close(); if (logins.get(providerId) === login) logins.delete(providerId) }
    })()
    return { url: url.toString(), completion }
  }
  async function getStatus(providerId) { await queue; const p = read().providers?.[providerId]; return { signedIn: !!(p?.access && p?.refresh), email: p?.email || null } }
  async function getAccess(providerId) {
    await queue
    const p = read().providers?.[providerId]
    if (!p?.access || !p?.refresh) throw new Error('ChatGPT sign-in expired. Sign in again in Config.')
    const accessToken = decrypt(p.access)
    if (p.expiresAt - now() >= 300000 || (p.expiresAt > now() && now() < p.earliestRefreshAt)) return { accessToken, resource: p.resource }
    if (!refreshes.has(providerId)) {
      const pending = (async () => {
        try {
          const tokens = await tokenRequest(p.authBaseURL, { grant_type: 'refresh_token', client_id: p.clientId, refresh_token: decrypt(p.refresh), resource: p.resource })
          if (!tokens.access_token || !tokens.refresh_token) throw new Error('Incomplete refresh response')
          await update(d => { const current = d.providers[providerId]; if (!current || current.refresh !== p.refresh) throw new Error('ChatGPT credentials changed during refresh'); current.access = encrypt(tokens.access_token); current.refresh = encrypt(tokens.refresh_token); current.expiresAt = now() + tokens.expires_in * 1000; current.earliestRefreshAt = Number(tokens.earliest_refresh_at || 0) * 1000; if (tokens.id_token) current.idToken = encrypt(tokens.id_token) })
          return { accessToken: tokens.access_token, resource: p.resource }
        } catch (e) {
          if (TERMINAL.has(e.code)) { await update(d => { const current = d.providers[providerId]; if (current?.refresh === p.refresh) { delete current.access; delete current.refresh; delete current.idToken } }); throw new Error('ChatGPT sign-in expired. Sign in again in Config.') }
          if (p.expiresAt > now()) return { accessToken, resource: p.resource }
          throw e
        }
      })().finally(() => refreshes.delete(providerId))
      refreshes.set(providerId, pending)
    }
    return refreshes.get(providerId)
  }
  async function logout(providerId) {
    cancelLogin(providerId)
    await queue
    const p = read().providers?.[providerId]
    if (!p) return
    if (p.refresh) { try { await request(`${p.authBaseURL}/api/accounts/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: decrypt(p.refresh), token_type_hint: 'refresh_token', client_id: p.clientId }) }) } catch {} }
    await update(d => { const current = d.providers[providerId]; if (current) { delete current.access; delete current.refresh; delete current.idToken; delete current.email } })
  }
  async function prune(ids) { await queue; for (const id of Object.keys(read().providers || {})) if (!ids.includes(id)) { await logout(id); await update(d => { delete d.providers[id] }) } }
  return { startLogin, cancelLogin, getStatus, getAccess, logout, prune }
}
let singleton
function getChatgptAuth() {
  if (!singleton) { const ds = require('./dataStore'); singleton = createChatgptAuth({ file: () => path.join(ds.paths().DATA_DIR, 'chatgpt-auth.json'), crypto: require('./safeStorageHelper') }) }
  return singleton
}
module.exports = { createChatgptAuth, getChatgptAuth, REF_PREFIX }
