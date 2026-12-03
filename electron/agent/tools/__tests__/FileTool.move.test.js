import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const { FileTool } = require('../FileTool')

describe('FileTool move', () => {
  let tmp
  const at = (...parts) => path.join(tmp, ...parts)
  const move = (from, to) => new FileTool().execute('id', { operation: 'move', path: from, destination: to })

  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-move-')) })
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  it('is offered to the model with a destination', () => {
    const { properties } = new FileTool().schema()
    expect(properties.operation.enum).toContain('move')
    expect(properties.destination).toBeTruthy()
  })

  it('moves a file byte for byte, creating the missing folders', async () => {
    const bytes = Buffer.from([0, 255, 13, 10, 200])
    fs.writeFileSync(at('a.bin'), bytes)
    const r = await move(at('a.bin'), at('sorted', 'bin', 'a.bin'))
    expect(r.success).toBe(true)
    expect(fs.readFileSync(at('sorted', 'bin', 'a.bin')).equals(bytes)).toBe(true)
    expect(fs.existsSync(at('a.bin'))).toBe(false)
  })

  it('renames a folder with its contents', async () => {
    fs.mkdirSync(at('old'))
    fs.writeFileSync(at('old', 'x.txt'), 'x')
    expect((await move(at('old'), at('new'))).success).toBe(true)
    expect(fs.readFileSync(at('new', 'x.txt'), 'utf8')).toBe('x')
  })

  it('never replaces an existing file or folder', async () => {
    fs.writeFileSync(at('a.txt'), 'A')
    fs.writeFileSync(at('b.txt'), 'B')
    const r = await move(at('a.txt'), at('b.txt'))
    expect(r.error).toMatch(/already exists/i)
    expect(fs.readFileSync(at('a.txt'), 'utf8') + fs.readFileSync(at('b.txt'), 'utf8')).toBe('AB')
  })

  it('refuses a missing source, a missing destination and a folder moved into itself', async () => {
    expect((await move(at('none'), at('x'))).error).toMatch(/not found/i)
    fs.mkdirSync(at('dir'))
    expect((await new FileTool().execute('id', { operation: 'move', path: at('dir') })).error).toMatch(/destination/i)
    expect((await move(at('dir'), at('dir', 'inner'))).error).toMatch(/inside itself/i)
    expect(fs.existsSync(at('dir', 'inner'))).toBe(false)
  })

  it.runIf(process.platform === 'win32')('changes only the letter case of a name', async () => {
    fs.writeFileSync(at('readme.md'), 'r')
    expect((await move(at('readme.md'), at('README.md'))).success).toBe(true)
    expect(fs.readdirSync(tmp)).toEqual(['README.md'])
  })
})
