import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
const { createChatgptAuth } = createRequire(import.meta.url)('../chatgptAuth')
describe('ChatGPT OAuth', () => {
  it('verifies the callback and persists encrypted credentials', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-oauth-'))
    const file = path.join(dir, 'auth.json')
    const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
    const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'test' }
    let nonce
    const enc = x => Buffer.from(JSON.stringify(x)).toString('base64url')
    const request = async url => {
      if (url.endsWith('jwks.json')) return { ok: true, json: async () => ({ keys: [jwk] }) }
      const header = enc({ alg: 'RS256', kid: 'test' })
      const payload = enc({ iss: 'https://auth.openai.com', aud: 'issued', sub: 'user', iat: 1000, exp: 5000, nonce, email: 'user@example.test' })
      const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), pair.privateKey).toString('base64url')
      return { ok: true, json: async () => ({ access_token: 'access-secret', refresh_token: 'refresh-secret', id_token: `${header}.${payload}.${signature}`, scope: 'chatgpt.tokens.use.direct', expires_in: 3600 }) }
    }
    const auth = createChatgptAuth({ file: () => file, crypto: { isAvailable: () => true, encryptString: x => `enc:${x}`, decryptString: x => x.slice(4) }, fetch: request, now: () => 1000000 })
    try {
      const login = await auth.startLogin({ providerId: 'p', authBaseURL: 'https://example.test', resource: 'https://example.test/v1' })
      const url = new URL(login.url); nonce = url.searchParams.get('nonce')
      const callback = new URL(url.searchParams.get('redirect_uri'))
      callback.search = new URLSearchParams({ state: url.searchParams.get('state'), code: 'code', client_id: 'issued' }).toString()
      await globalThis.fetch(callback)
      await login.completion
      expect(await auth.getStatus('p')).toEqual({ signedIn: true, email: 'user@example.test' })
      const raw = fs.readFileSync(file, 'utf8')
      expect(raw).toContain('enc:refresh-secret')
      expect(JSON.parse(raw).providers.p.clientId).toBe('issued')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
