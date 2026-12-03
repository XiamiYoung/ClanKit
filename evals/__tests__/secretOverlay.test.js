import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { overlayConfigSecrets, stripSecrets } = require('../driver/secretOverlay.cjs')

let dir, ds, restore
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-'))
  const CONFIG_FILE = path.join(dir, 'config.json')
  const read = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback
  const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data))
  ds = {
    paths: () => ({ CONFIG_FILE }),
    readJSON: read,
    writeJSON: write,
    readJSONAsync: async (file, fallback) => read(file, fallback),
    writeJSONAtomic: async (file, data) => write(file, data),
  }
  restore = overlayConfigSecrets(ds, { providers: [{ id: 'p1', apiKey: 'SECRET' }], langfuse: { secretKey: 'LFSECRET' } })
})
afterEach(() => { restore(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('overlayConfigSecrets', () => {
  it('reading config returns keys, file has none', async () => {
    const file = ds.paths().CONFIG_FILE
    ds.writeJSON(file, { providers: [{ id: 'p1', apiKey: 'SECRET' }], smtp: { pass: 'MAIL' }, langfuse: { secretKey: 'LFSECRET' } })
    await ds.writeJSONAtomic(file, ds.readJSON(file))
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/SECRET|MAIL/)
    expect(ds.readJSON(file).providers[0].apiKey).toBe('SECRET')
    expect((await ds.readJSONAsync(file)).langfuse.secretKey).toBe('LFSECRET')
  })

  it('leaves other files untouched', () => {
    const other = path.join(dir, 'tools.json')
    ds.writeJSON(other, { providers: [{ id: 'p1', apiKey: 'keep' }] })
    expect(ds.readJSON(other).providers[0].apiKey).toBe('keep')
  })

  it('restore() puts the original methods back', () => {
    const file = ds.paths().CONFIG_FILE
    restore()
    ds.writeJSON(file, { providers: [{ id: 'p1' }] })
    expect(ds.readJSON(file).providers[0].apiKey).toBeUndefined()
  })

  it('stripSecrets does not mutate its input', () => {
    const config = { providers: [{ id: 'p1', apiKey: 'SECRET' }] }
    expect(stripSecrets(config).providers[0].apiKey).toBeUndefined()
    expect(config.providers[0].apiKey).toBe('SECRET')
  })
})
