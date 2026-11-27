import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { snapshotDocs, flatName } = require('../tools/snapshot-docs.cjs')

let root
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-test-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

function write(relative, text) {
  const file = path.join(root, 'from', relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

describe('flatName', () => {
  it('flattens folders so every doc is one file in the knowledge base', () => {
    expect(flatName('README.md')).toBe('README.md')
    expect(flatName('docs/architecture/plans.md')).toBe('docs--architecture--plans.md')
  })
})

describe('snapshotDocs', () => {
  it('copies redacted docs and reports what it replaced', () => {
    write('README.md', 'Contact jane@example.org about account 123456789012.')
    write('docs/a.md', 'Plain text about plans.')
    const out = path.join(root, 'out')
    const report = snapshotDocs({ from: path.join(root, 'from'), out, files: ['README.md', 'docs/a.md'] })
    expect(fs.readFileSync(path.join(out, 'README.md'), 'utf8')).toBe('Contact <EMAIL> about account <ACCOUNT_ID>.')
    expect(fs.readFileSync(path.join(out, 'docs--a.md'), 'utf8')).toBe('Plain text about plans.')
    expect(report.files['README.md']).toMatchObject({ email: 1, accountId: 1 })
    expect(report.residue).toEqual([])
  })

  it('reports residue that redaction missed and does not hide it', () => {
    write('a.md', 'Token blob ' + 'aB3'.repeat(16) + ' end') // long token: not redacted by a rule, flagged by the safety net
    const report = snapshotDocs({ from: path.join(root, 'from'), out: path.join(root, 'out'), files: ['a.md'] })
    expect(report.residue.map(item => item.name)).toContain('longToken')
  })

  it('fails when a listed file does not exist', () => {
    expect(() => snapshotDocs({ from: path.join(root, 'from'), out: path.join(root, 'out'), files: ['missing.md'] })).toThrow(/missing\.md/)
  })

  it('refuses to snapshot AGENTS.md', () => {
    write('AGENTS.md', 'x')
    expect(() => snapshotDocs({ from: path.join(root, 'from'), out: path.join(root, 'out'), files: ['AGENTS.md'] })).toThrow(/AGENTS\.md/)
  })
})
