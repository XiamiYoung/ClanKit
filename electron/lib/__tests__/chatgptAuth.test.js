import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { createChatgptAuth } = require('../chatgptAuth')

describe('ChatGPT authentication', () => {
  it('serializes concurrent refreshes and stores the rotated token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-auth-'))
    const file = path.join(dir, 'auth.json')
    fs.writeFileSync(file, JSON.stringify({ providers: { p: { clientId: 'client', authBaseURL: 'https://example.test', resource: 'https://example.test/v1', access: 'enc:old', refresh: 'enc:refresh-old', expiresAt: 1, earliestRefreshAt: 0 } } }))
    let calls = 0
    const auth = createChatgptAuth({ file: () => file, crypto: { isAvailable: () => true, encryptString: s => `enc:${s}`, decryptString: s => s.slice(4) }, now: () => 1000, fetch: async () => { calls++; return { ok: true, json: async () => ({ access_token: 'new', refresh_token: 'refresh-new', expires_in: 3600 }) } } })
    try {
      const results = await Promise.all([auth.getAccess('p'), auth.getAccess('p'), auth.getAccess('p')])
      expect(calls).toBe(1)
      expect(results.map(r => r.accessToken)).toEqual(['new', 'new', 'new'])
      expect(JSON.parse(fs.readFileSync(file)).providers.p.refresh).toBe('enc:refresh-new')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

it('keeps a valid token on a transient refresh failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-auth-'))
  const file = path.join(dir, 'auth.json')
  fs.writeFileSync(file, JSON.stringify({ providers: { p: { clientId: 'client', authBaseURL: 'https://example.test', resource: 'https://example.test/v1', access: 'enc:old', refresh: 'enc:refresh-old', expiresAt: 120000, earliestRefreshAt: 0 } } }))
  const auth = createChatgptAuth({ file: () => file, crypto: { isAvailable: () => true, encryptString: s => `enc:${s}`, decryptString: s => s.slice(4) }, now: () => 1000, fetch: async () => { throw new Error('offline') } })
  try { expect((await auth.getAccess('p')).accessToken).toBe('old'); expect(JSON.parse(fs.readFileSync(file)).providers.p.refresh).toBe('enc:refresh-old') }
  finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
it('clears credentials on terminal refresh errors and preserves registration', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-auth-'))
  const file = path.join(dir, 'auth.json')
  fs.writeFileSync(file, JSON.stringify({ providers: { p: { clientId: 'client', authBaseURL: 'https://example.test', resource: 'https://example.test/v1', access: 'enc:old', refresh: 'enc:refresh-old', expiresAt: 1, earliestRefreshAt: 0 } } }))
  const auth = createChatgptAuth({ file: () => file, crypto: { isAvailable: () => true, encryptString: s => `enc:${s}`, decryptString: s => s.slice(4) }, now: () => 1000, fetch: async () => ({ ok: false, status: 400, json: async () => ({ error: 'refresh_token_reused' }) }) })
  try { await expect(auth.getAccess('p')).rejects.toThrow('Sign in again'); expect(await auth.getStatus('p')).toEqual({ signedIn: false, email: null }); expect(JSON.parse(fs.readFileSync(file)).providers.p.clientId).toBe('client') }
  finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
