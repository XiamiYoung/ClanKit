// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { getBackend } = require('../backends')

const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
const codex = getBackend('codex')
const configured = executablePath => ({ providers: [{ type: 'codex', settings: { executablePath } }] })
const nowhere = { env: { PATH: '' }, homeDir: path.join(os.tmpdir(), 'clankit-no-home') }
let dir

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-program-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('finding an external program', () => {
  it('finds the program inside a chosen folder', () => {
    const program = path.join(dir, name)
    fs.writeFileSync(program, '')
    expect(codex.locateExecutable(configured(dir), nowhere)).toBe(program)
  })

  it('still accepts the full path of the program', () => {
    const program = path.join(dir, 'custom-name')
    fs.writeFileSync(program, '')
    expect(codex.locateExecutable(configured(program), nowhere)).toBe(program)
  })

  it('does not look elsewhere when the chosen folder lacks the program', () => {
    const other = path.join(dir, 'other')
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(dir, name), '')
    expect(codex.locateExecutable(configured(other), { ...nowhere, env: { PATH: dir } })).toBeNull()
  })

  it('searches the usual places when nothing is chosen', () => {
    const program = path.join(dir, name)
    fs.writeFileSync(program, '')
    expect(codex.locateExecutable(configured(null), { ...nowhere, env: { PATH: dir } })).toBe(program)
  })
})
