import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { app, ipcMain, safeStorage } = require('electron')
const ds = require('../../lib/dataStore')
const storeIpc = require('../store')
const originalGetPath = app.getPath
const originalHandle = ipcMain.handle
const originalAvailable = safeStorage.isEncryptionAvailable
const originalDataPath = process.env.CLANKIT_DATA_PATH
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-langfuse-config-'))
const handlers = new Map()
let configFile

beforeAll(() => {
  app.getPath = () => root
  safeStorage.isEncryptionAvailable = () => true
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler)
  configFile = ds.init().CONFIG_FILE
  storeIpc.register({ DEFAULT_CONFIG: { providers: [], utilityModel: {}, sandboxConfig: {} } })
})

beforeEach(() => {
  ds.writeJSON(configFile, {
    language: 'en',
    langfuse: { enabled: true, baseUrl: 'http://localhost:3000', publicKey: 'pk-test', secretKey: 'sk-private-value' },
  })
})

afterAll(() => {
  app.getPath = originalGetPath
  ipcMain.handle = originalHandle
  safeStorage.isEncryptionAvailable = originalAvailable
  if (originalDataPath === undefined) delete process.env.CLANKIT_DATA_PATH
  else process.env.CLANKIT_DATA_PATH = originalDataPath
  if (root.startsWith(path.join(os.tmpdir(), 'clankit-langfuse-config-'))) fs.rmSync(root, { recursive: true, force: true })
})

describe('Langfuse main-process configuration', () => {
  it.each([
    { providers: [{ id: 'p', apiKey: 'provider-key' }] },
    { smtp: { pass: 'smtp-password' } },
    { langfuse: { secretKey: 'langfuse-secret' } },
  ])('refuses configuration reads and saves after credential decryption fails', async config => {
    ds.writeJSON(configFile, config)
    const originalFile = fs.readFileSync(configFile, 'utf8')
    const decrypt = safeStorage.decryptString
    safeStorage.decryptString = () => { throw new Error('Wrong Electron encryption context') }
    try {
      expect(() => ds.readJSON(configFile, {})).toThrow(/decrypt/i)
      await expect(ds.readJSONAsync(configFile, {})).rejects.toThrow(/decrypt/i)
      expect(() => handlers.get('store:save-config')(null, { language: 'zh' })).toThrow(/decrypt/i)
      expect(fs.readFileSync(configFile, 'utf8')).toBe(originalFile)
    } finally { safeStorage.decryptString = decrypt }
  })

  it('encrypts the secret on disk and decrypts synchronous and asynchronous reads', async () => {
    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    expect(raw.langfuse.secretKey).toMatch(/^enc:v1:/)
    expect(raw.langfuse.secretKey).not.toContain('sk-private-value')
    expect(ds.readJSON(configFile, {}).langfuse.secretKey).toBe('sk-private-value')
    expect((await ds.readJSONAsync(configFile, {})).langfuse.secretKey).toBe('sk-private-value')
    await ds.writeJSONAtomic(configFile, { langfuse: { secretKey: 'sk-atomic' } })
    expect(JSON.parse(fs.readFileSync(configFile, 'utf8')).langfuse.secretKey).toMatch(/^enc:v1:/)
    expect(ds.readJSON(configFile, {}).langfuse.secretKey).toBe('sk-atomic')
  })

  it('never returns the secret to the renderer or mutates the stored configuration', () => {
    const rendererConfig = handlers.get('store:get-config')()
    expect(rendererConfig.langfuse).toEqual({ enabled: true, baseUrl: 'http://localhost:3000', publicKey: 'pk-test' })
    expect(ds.readJSON(configFile, {}).langfuse.secretKey).toBe('sk-private-value')
  })

  it.each([undefined, '', '[REDACTED]'])('preserves the main-process secret when a renderer roundtrip supplies %s', (secretKey) => {
    const incoming = { langfuse: { enabled: false, baseUrl: 'http://localhost:3000', ...(secretKey === undefined ? {} : { secretKey }) } }
    handlers.get('store:save-config')(null, incoming)
    const saved = ds.readJSON(configFile, {})
    expect(saved.langfuse.secretKey).toBe('sk-private-value')
    expect(saved.langfuse.publicKey).toBe('pk-test')
    expect(saved.langfuse.enabled).toBe(false)
  })

  it('migrates an existing plaintext Langfuse secret when loading renderer configuration', () => {
    fs.writeFileSync(configFile, JSON.stringify({ langfuse: { secretKey: 'sk-legacy' } }))
    const result = handlers.get('store:get-config')()
    expect(result.langfuse.secretKey).toBeUndefined()
    expect(JSON.parse(fs.readFileSync(configFile, 'utf8')).langfuse.secretKey).toMatch(/^enc:v1:/)
    expect(ds.readJSON(configFile, {}).langfuse.secretKey).toBe('sk-legacy')
  })
})
