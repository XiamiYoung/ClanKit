// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { build } = require('../../../../package.json')

describe('external agent packaging', () => {
  it('unpacks the Claude adapter and its SDK for the external Node process', () => {
    expect(build.asarUnpack).toContain('node_modules/@agentclientprotocol/claude-agent-acp/**/*')
    expect(build.asarUnpack).toContain('node_modules/@anthropic-ai/claude-agent-sdk/**/*')
  })
})
