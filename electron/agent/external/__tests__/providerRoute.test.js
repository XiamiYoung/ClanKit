// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { compatibleProviderTypes, resolveProviderRoute } = require('../providerRoute')

let home
let cwd
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-home-'))
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-cwd-'))
})
afterEach(() => { for (const dir of [home, cwd]) fs.rmSync(dir, { recursive: true, force: true }) })

const provider = (type, over = {}) => ({ id: 'p', name: 'P', type, apiKey: 'sk-secret', baseURL: 'http://127.0.0.1:9/api/', ...over })
const route = (backend, entry, model = 'm1') => resolveProviderRoute({ backend, provider: entry, model, cwd, homeDir: home, env: {} })
const settings = (dir, name, body) => {
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.claude', name), JSON.stringify(body))
}

describe('provider route', () => {
  it('rejects an incompatible provider type', () => {
    expect(compatibleProviderTypes('claude-code')).toEqual(['anthropic'])
    expect(compatibleProviderTypes('codex')).toEqual(['openai', 'openai_official', 'custom'])
    for (const type of ['openai_chatgpt', 'claude_subscription', 'anthropic']) {
      expect(() => route('codex', provider(type))).toThrowError(expect.objectContaining({ code: 'provider_incompatible' }))
    }
    expect(() => route('claude-code', provider('custom'))).toThrowError(expect.objectContaining({ code: 'provider_incompatible' }))
  })

  it('rejects a provider without key or baseURL', () => {
    for (const entry of [undefined, provider('custom', { apiKey: '' }), provider('custom', { baseURL: '' })]) {
      expect(() => route('codex', entry)).toThrowError(expect.objectContaining({ code: 'provider_incomplete' }))
    }
    expect(() => route('claude-code', provider('anthropic'), null)).toThrowError(expect.objectContaining({ code: 'provider_incomplete' }))
  })

  it('reports a conflicting Claude settings env', () => {
    settings(cwd, 'settings.local.json', { env: { ANTHROPIC_BASE_URL: 'http://elsewhere' } })
    expect(() => route('claude-code', provider('anthropic'))).toThrowError(expect.objectContaining({ code: 'provider_conflict' }))
    fs.rmSync(path.join(cwd, '.claude'), { recursive: true })
    settings(home, 'settings.json', { apiKeyHelper: 'script' })
    expect(() => route('claude-code', provider('anthropic'))).toThrowError(expect.objectContaining({ code: 'provider_conflict' }))
    settings(home, 'settings.json', { env: { FOO: '1' } })
    expect(() => route('claude-code', provider('anthropic'))).not.toThrow()
  })

  it('builds Claude env and Codex providers/set', () => {
    expect(route('claude-code', provider('anthropic'))).toEqual({
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/api', ANTHROPIC_AUTH_TOKEN: 'sk-secret', ANTHROPIC_MODEL: 'm1', ANTHROPIC_SMALL_FAST_MODEL: 'm1' },
      setProvider: null,
    })
    expect(route('codex', provider('custom'))).toEqual({
      env: { CODEX_CONFIG: '{"model":"m1"}' },
      setProvider: { providerId: 'openai', apiType: 'openai', baseUrl: 'http://127.0.0.1:9/api/v1', headers: { Authorization: 'Bearer sk-secret' } },
    })
    // The same address and header ClanKit uses for this provider type.
    expect(route('codex', provider('openai')).setProvider).toMatchObject({ baseUrl: 'http://127.0.0.1:9/api/proxy/openai/v1', headers: { 'x-api-key': 'sk-secret' } })
    expect(route('codex', provider('openai_official', { baseURL: 'http://127.0.0.1:9/v1' })).setProvider.baseUrl).toBe('http://127.0.0.1:9/v1')
  })

  it('errors never contain the key', () => {
    settings(cwd, 'settings.json', { env: { ANTHROPIC_API_KEY: 'sk-other' } })
    for (const run of [() => route('codex', provider('google')), () => route('claude-code', provider('anthropic'))]) {
      let message = ''
      try { run() } catch (error) { message = error.message }
      expect(message).not.toBe('')
      expect(message).not.toMatch(/sk-secret|sk-other/)
    }
  })
})
