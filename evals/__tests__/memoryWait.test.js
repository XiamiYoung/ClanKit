import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { waitForMemory } = require('../driver/memoryWait.cjs')

const fast = { timeoutMs: 400, quietMs: 40, pollMs: 5 }

describe('waitForMemory', () => {
  it('returns what was stored once it stops changing', async () => {
    let reads = 0
    const result = await waitForMemory({ ...fast, triggered: () => true, read: () => (++reads < 4 ? {} : reads < 6 ? { a: 'one' } : { a: 'one two' }) })
    expect(result).toEqual({ triggered: true, memories: { a: 'one two' } })
  })

  it('gives up when extraction never starts', async () => {
    const result = await waitForMemory({ ...fast, timeoutMs: 60, triggered: () => false, read: () => ({ a: 'from the memory tool' }) })
    expect(result).toEqual({ triggered: false, memories: { a: 'from the memory tool' } })
  })
})
