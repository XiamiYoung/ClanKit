import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { copyFulltextIndex } = require('../tools/sharedKb.cjs')

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sharedkb-')) }

describe('copyFulltextIndex (worker must see the shared knowledge base fulltext index)', () => {
  it('copies fulltext.json from the shared data folder into the worker knowledge folder', () => {
    const shared = tmp(), worker = tmp()
    fs.mkdirSync(path.join(shared, 'knowledge', 'kb1'), { recursive: true })
    fs.writeFileSync(path.join(shared, 'knowledge', 'kb1', 'fulltext.json'), '{"x":1}')
    copyFulltextIndex({ sharedDataDir: shared, workerKnowledgeDir: worker, kbId: 'kb1' })
    expect(fs.readFileSync(path.join(worker, 'kb1', 'fulltext.json'), 'utf8')).toBe('{"x":1}')
  })

  it('fails loudly when the shared index is missing instead of silently running vector-only', () => {
    expect(() => copyFulltextIndex({ sharedDataDir: tmp(), workerKnowledgeDir: tmp(), kbId: 'kb1' })).toThrow(/no fulltext index/)
  })
})
