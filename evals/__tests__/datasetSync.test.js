import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'

const require = createRequire(import.meta.url)
const { itemIdFor, syncDataset } = require('../runner/datasetSync.cjs')

const dataset = { name: 'demo-v1', version: 1, description: 'd', items: [{ id: 'q01', input: { prompt: 'a' }, expectedOutput: { x: 1 } }, { id: 'q02', input: { prompt: 'b' }, expectedOutput: { x: 2 } }] }

function fakeClient() {
  const stored = []
  return {
    stored,
    dataset: {
      get: async () => ({ items: stored.map(item => ({ input: item.input, expectedOutput: item.expectedOutput })) }),
      createItem: async item => { stored.push(item) },
    },
    api: { datasets: { create: async () => {} } },
  }
}

describe('itemIdFor', () => {
  it('is a sha256 of "<dataset>:<item>" by default (existing datasets keep their ids)', () => {
    const expected = crypto.createHash('sha256').update('demo-v1:q01').digest('hex')
    expect(itemIdFor(dataset, dataset.items[0])).toBe(expected)
  })

  it('is readable ("<dataset>-<item>") when the dataset sets readableIds, so Langfuse sorts items in order', () => {
    const readable = { ...dataset, readableIds: true }
    expect(itemIdFor(readable, readable.items[0])).toBe('demo-v1-q01')
    expect(['demo-v1-q10', 'demo-v1-q02'].sort()).toEqual(['demo-v1-q02', 'demo-v1-q10'])
  })
})

describe('syncDataset ids', () => {
  it('uploads items under the readable ids', async () => {
    const client = fakeClient()
    await syncDataset(client, { ...dataset, readableIds: true })
    expect(client.stored.map(item => item.id)).toEqual(['demo-v1-q01', 'demo-v1-q02'])
  })
})
