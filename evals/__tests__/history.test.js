import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { buildHistoryRecord, writeHistoryRecord } = require('../golden/history.cjs')

const suite = { name: 'golden-chat', dataset: { name: 'golden-chat-dev', version: 1, items: [{ id: 'C01', metadata: { critical: true, holdout: false } }, { id: 'C02', metadata: {} }] } }
const summary = {
  runName: 'golden-chat/2026-11-27T10:00:00.000Z', experimentUrl: 'http://x/e',
  items: [{ itemId: 'C01', outcome: 'completed', error: 'sk-leak', traceUrl: 'http://x/t', scores: [{ name: 'task_correct', value: 1, comment: 'REPLY TEXT' }] }],
}
const outputs = { C01: { response: 'REPLY TEXT', efficiency: { calls: 1, inputTokens: 10 } } }
const record = () => buildHistoryRecord({ summary, suite, outputs, versions: { gitCommit: 'abc', model: 'm' } })

describe('history record', () => {
  it('maps scores and marks partial runs', () => {
    expect(record()).toMatchObject({
      schema: 1, suite: 'golden-chat', datasetName: 'golden-chat-dev', datasetVersion: 1, startedAt: '2026-11-27T10:00:00.000Z', full: false,
      versions: { gitCommit: 'abc', model: 'm' },
      items: [{ id: 'C01', outcome: 'completed', critical: true, holdout: false, scores: { task_correct: 1 }, efficiency: { calls: 1, inputTokens: 10 }, traceUrl: 'http://x/t' }],
    })
    const complete = { ...summary, items: [...summary.items, { itemId: 'C02', outcome: 'error' }] }
    expect(buildHistoryRecord({ summary: complete, suite, outputs, versions: {} }).full).toBe(true)
  })

  it('contains no reply text, comments or errors', () => {
    expect(JSON.stringify(record())).not.toMatch(/REPLY TEXT|sk-leak/)
  })

  it('writes a file name that is safe on Windows', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-'))
    const file = writeHistoryRecord(record(), path.join(dir, 'history'))
    expect(path.basename(file)).toBe('golden-chat-2026-11-27T10-00-00-000Z.json')
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).items).toHaveLength(1)
  })
})
