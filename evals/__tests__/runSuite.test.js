import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { runSuite } = require('../run-suite.cjs')

function harness(overrides = {}) {
  const calls = []
  const options = {
    suite: 'golden', batch: 'next', args: ['--model', 'm'], categories: ['golden-chat', 'golden-tools'], snapshots: [], log: () => {},
    healthy: async () => true,
    run: (script, args, batch) => { calls.push([script, ...args, `batch=${batch}`].join(' ')); return 0 },
    ...overrides,
  }
  return { calls, result: runSuite(options) }
}

describe('runSuite', () => {
  it('runs every category, then downloads the batch into the dashboard', async () => {
    const { calls, result } = harness()
    await result
    expect(calls).toEqual([
      'runner/run.cjs golden-chat --model m batch=next',
      'runner/run.cjs golden-tools --model m batch=next',
      'dashboard/download.cjs golden next batch=next',
    ])
  })

  it('does not start without Langfuse', async () => {
    const { calls, result } = harness({ healthy: async () => false })
    await expect(result).rejects.toThrow(/Langfuse/)
    expect(calls).toEqual([])
  })

  it('does not reuse the name of a batch that already has a snapshot', async () => {
    const { calls, result } = harness({ snapshots: ['2026-01-01T00-00-00-000Z-next.js'] })
    await expect(result).rejects.toThrow(/already/)
    expect(calls).toEqual([])
  })

  it('runs the remaining suites but downloads nothing when one fails', async () => {
    const calls = []
    const run = (script, args) => { calls.push(args[0]); return args[0] === 'golden-chat' ? 1 : 0 }
    await expect(harness({ run }).result).rejects.toThrow(/golden-chat/)
    expect(calls).toEqual(['golden-chat', 'golden-tools'])
  })

  it('reports a failed download', async () => {
    const run = script => (script.includes('download') ? 1 : 0)
    await expect(harness({ run }).result).rejects.toThrow(/download/i)
  })

  it('needs a plain batch name', async () => {
    await expect(harness({ batch: '--model' }).result).rejects.toThrow(/Usage/)
    await expect(harness({ batch: undefined }).result).rejects.toThrow(/Usage/)
  })
})
