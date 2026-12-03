// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const native = require('../nativeSources')

const original = { ...native.deps }
afterEach(() => Object.assign(native.deps, original))

const MCP_TEXT = [
  '**MCP servers:** 5 (1 failed, 1 needs authentication, 1 connecting, 1 connected, 1 disabled)',
  '', '**Failed**', '- `plugin:github:github`: bad request',
  '', '**Needs authentication**', '- `linear` (user)',
  '', '**Connecting**', '- `playwright`',
  '', '**Connected**', '- `node_repl`: 4 tools',
  '', '**Disabled:** `codex_app`',
  '', 'Run `/mcp reconnect <server>` to reconnect one server.',
].join('\n')

describe('reading what a tool reports', () => {
  it('reads every server with its status', () => {
    expect(native.parseMcpList(MCP_TEXT)).toEqual([
      { name: 'plugin:github:github', status: 'failed' }, { name: 'linear', status: 'needs-auth' },
      { name: 'playwright', status: 'connecting' }, { name: 'node_repl', status: 'connected' }, { name: 'codex_app', status: 'disabled' },
    ])
    expect(native.parseMcpList('No MCP servers are configured.')).toEqual([])
  })

  it('gives no list rather than a partial or guessed one', () => {
    expect(native.parseMcpList('Something else')).toBeNull()
    expect(native.parseMcpList('**MCP servers:** 3 (3 connected)\n\n**Connected**\n- `only-one`')).toBeNull()
    expect(native.parseSkillList('Unexpected')).toBeNull()
  })

  it('reads skill names, including namespaced ones', () => {
    expect(native.parseSkillList('Available skills:\n- pages:write-page: Write a page\n- plain')).toEqual(['pages:write-page', 'plain'])
    expect(native.parseSkillList('No skills configured.')).toEqual([])
  })
})

describe('switching Codex native sources off for one session', () => {
  it('changes nothing when both stay on', async () => {
    expect(await native.codexOverrides({ nativeMcp: true, nativeSkills: true })).toBeNull()
  })

  it('removes native skills from the session', async () => {
    expect(await native.codexOverrides({ nativeMcp: true, nativeSkills: false }))
      .toEqual({ skills: { include_instructions: false, bundled: { enabled: false } } })
  })

  it('disables every configured server and apps, keeping each transport valid', async () => {
    native.deps.codexServers = vi.fn(async () => [
      { name: 'local', transport: { type: 'stdio', command: 'node', args: ['s.js'] } },
      { name: 'remote', transport: { type: 'streamable_http', url: 'https://example.test/mcp' } },
    ])
    expect(await native.codexOverrides({ nativeMcp: false, nativeSkills: true, executable: 'codex', cwd: 'here' })).toEqual({
      features: { apps: false },
      mcp_servers: { local: { command: 'node', args: ['s.js'], enabled: false }, remote: { url: 'https://example.test/mcp', enabled: false } },
    })
    expect(native.deps.codexServers).toHaveBeenCalledWith({ executable: 'codex', cwd: 'here' })
  })

  it('fails when the configured servers cannot be listed', async () => {
    native.deps.codexServers = async () => { throw new Error('boom') }
    await expect(native.codexOverrides({ nativeMcp: false, nativeSkills: true })).rejects.toMatchObject({ code: 'native_mcp_unsupported' })
  })

  it('merges into overrides the user already set', () => {
    expect(native.mergeConfig({ features: { a: true }, model: 'm' }, { features: { apps: false } }))
      .toEqual({ features: { a: true, apps: false }, model: 'm' })
  })
})

describe('discovering effective native sources', () => {
  const runner = (listings, commands) => options => ({
    open: async () => { if (commands) options.onCommands(commands); return {} },
    listing: async command => { if (listings[command] instanceof Error) throw listings[command]; return listings[command] },
    dispose: vi.fn(async () => {}),
  })

  it('reports lists for sources that are on and off for those that are off', async () => {
    const createRunner = vi.fn(runner({ '/mcp': MCP_TEXT, '/skills': 'Available skills:\n- one' }))
    const on = await native.discoverNativeSources({ backend: 'codex', cwd: 'c', config: {}, nativeMcp: true, nativeSkills: true, createRunner })
    expect(on.mcp).toMatchObject({ state: 'ok' })
    expect(on.mcp.servers).toHaveLength(5)
    expect(on.skills).toEqual({ state: 'ok', names: ['one'] })
    const off = await native.discoverNativeSources({ backend: 'codex', cwd: 'c', config: {}, nativeMcp: false, nativeSkills: false, createRunner })
    expect(off).toEqual({ mcp: { state: 'off', servers: [] }, skills: { state: 'off', names: [] } })
    expect(createRunner.mock.calls[1][0]).toMatchObject({ nativeMcp: false, nativeSkills: false, discovery: true })
  })

  it('takes Claude Code skills from the commands it marks as skills', async () => {
    const commands = [{ name: 'review', _meta: { jetbrains: { air: { kind: 'skill' } } } }, { name: 'compact' }]
    const result = await native.discoverNativeSources({ backend: 'claude-code', cwd: 'c', config: {}, nativeMcp: true, nativeSkills: true, createRunner: runner({ '/mcp': 'No MCP servers are configured.' }, commands) })
    expect(result).toEqual({ mcp: { state: 'ok', servers: [] }, skills: { state: 'ok', names: ['review'] } })
  })

  it('says unknown or failed instead of showing an empty list', async () => {
    const claude = await native.discoverNativeSources({ backend: 'claude-code', cwd: 'c', config: {}, nativeMcp: true, nativeSkills: true, commandWaitMs: 10, createRunner: runner({ '/mcp': 'odd text' }) })
    expect(claude).toEqual({ mcp: { state: 'unknown', servers: [] }, skills: { state: 'unknown', names: [] } })
    const codex = await native.discoverNativeSources({ backend: 'codex', cwd: 'c', config: {}, nativeMcp: true, nativeSkills: true, createRunner: runner({ '/mcp': new Error('no'), '/skills': 'No skills configured.' }) })
    expect(codex).toEqual({ mcp: { state: 'failed', servers: [] }, skills: { state: 'ok', names: [] } })
  })
})
