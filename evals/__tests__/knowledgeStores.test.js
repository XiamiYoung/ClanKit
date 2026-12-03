// @vitest-environment node
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const { initKnowledgeStores, buildKnowledgeBases } = require('../driver/knowledgeFixture.cjs')

describe('knowledge stores in the eval app', () => {
  it('are ready, like after app startup, even when an item declares no knowledge base', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-kb-'))
    const paths = { DATA_DIR: root, MODELS_DIR: path.join(root, 'models') }
    initKnowledgeStores(paths)
    expect(await buildKnowledgeBases({ definitions: [], paths })).toEqual({})
    const store = require('../../electron/lib/localVectorStore')
    expect(() => store.getKnowledgeBase('missing')).not.toThrow()
    fs.rmSync(root, { recursive: true, force: true })
  })
})
