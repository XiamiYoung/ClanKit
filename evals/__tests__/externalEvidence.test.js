import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { observeExternalTools } = require('../driver/externalEvidence.cjs')

describe('external bridge evidence', () => {
  it('records actual executions per member and preserves the tool result', async () => {
    const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))
    const module = { build: () => [{ name: 'load_skill', execute, preApproved: true }] }
    const original = module.build
    const calls = []
    const exposures = []
    const restore = observeExternalTools([[module, 'build']], calls, exposures)
    const [tool] = module.build({ agentId: 'a' })
    expect(tool.preApproved).toBe(true)
    expect(await tool.execute('call', { skillId: 'notes' })).toEqual({ content: [{ type: 'text', text: 'ok' }] })
    expect(calls).toEqual([{ tool: 'bridge:load_skill', method: 'MCP', body: { skillId: 'notes' }, agentId: 'a' }])
    expect(exposures).toEqual([{ agentId: 'a', tools: ['load_skill'] }])
    expect(execute).toHaveBeenCalledOnce()
    restore()
    expect(module.build).toBe(original)
  })
})
