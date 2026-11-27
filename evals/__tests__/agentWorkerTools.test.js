import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { httpToolsFor } = require('../runner/runnerUtils.cjs')

describe('httpToolsFor (tools a suite hook hands to the agent)', () => {
  it('passes the hook tools through unchanged', () => {
    const tools = [{ id: 'get_order_info', name: 'get_order_info', type: 'code', language: 'javascript', code: 'return 1' }]
    expect(httpToolsFor({ tools })).toBe(tools)
  })

  it('defaults to no tools when the hook returns none', () => {
    expect(httpToolsFor({})).toEqual([])
    expect(httpToolsFor(undefined)).toEqual([])
  })

  it('rejects a tools value that is not an array', () => {
    expect(() => httpToolsFor({ tools: 'oops' })).toThrow(/tools must be an array/)
  })
})
