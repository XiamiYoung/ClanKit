// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { mcpFingerprint } = require('../sessionStore')

describe('MCP session fingerprint', () => {
  it('remains stable across processes and changes when configuration changes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-fingerprint-'))
    const servers = [{ name: 'server', headers: [{ name: 'Authorization', value: 'secret-token' }] }]
    try {
      const first = mcpFingerprint(dir, servers)
      const script = 'const {mcpFingerprint}=require(process.argv[1]);process.stdout.write(mcpFingerprint(process.argv[2],JSON.parse(process.argv[3])))'
      const second = execFileSync(process.execPath, ['-e', script, require.resolve('../sessionStore'), dir, JSON.stringify(servers)], { encoding: 'utf8' })
      expect(second).toBe(first)
      expect(mcpFingerprint(dir, [{ ...servers[0], name: 'other' }])).not.toBe(first)
      expect(first).not.toContain('secret-token')
      expect(mcpFingerprint(dir, [])).toBeNull()
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
