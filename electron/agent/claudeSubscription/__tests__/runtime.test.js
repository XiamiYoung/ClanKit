import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { locateExecutable, buildChildEnv, buildQueryOptions, loadSdk } = require('../runtime')

const home = path.join(path.sep, 'home', 'me')
const binary = process.platform === 'win32' ? 'claude.exe' : 'claude'
const standard = path.join(home, '.local', 'bin', binary)
const onPathDir = path.join(path.sep, 'opt', 'tools')
const only = (...files) => file => files.includes(file)
const notInstalled = expect.objectContaining({ name: 'ClaudeSubscriptionError', code: 'not_installed' })

describe('buildChildEnv', () => {
  it('drops every Anthropic and Claude variable except the config directory, and adds the two switches', () => {
    const input = {
      PATH: 'p', HTTPS_PROXY: 'h', ANTHROPIC_API_KEY: 'k', anthropic_base_url: 'u',
      CLAUDECODE: '1', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: 'd',
    }
    expect(buildChildEnv(input)).toEqual({
      PATH: 'p', HTTPS_PROXY: 'h', CLAUDE_CONFIG_DIR: 'd',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    })
    expect(input.ANTHROPIC_API_KEY).toBe('k')
  })
})

describe('locateExecutable', () => {
  it('uses the configured path when it exists', () => {
    expect(locateExecutable({ executablePath: '/x/claude', env: {}, homedir: home, exists: only('/x/claude') })).toBe('/x/claude')
  })

  it('does not fall back when the configured path is missing', () => {
    expect(() => locateExecutable({ executablePath: '/x/claude', env: {}, homedir: home, exists: only(standard) })).toThrow(notInstalled)
  })

  it('looks in the standard install directory before PATH', () => {
    const onPath = path.join(onPathDir, binary)
    const env = { PATH: onPathDir }
    expect(locateExecutable({ executablePath: '', env, homedir: home, exists: only(standard, onPath) })).toBe(standard)
    expect(locateExecutable({ env, homedir: home, exists: only(onPath) })).toBe(onPath)
  })

  it('reads the Windows spelling of PATH', () => {
    const onPath = path.join(onPathDir, binary)
    const env = { Path: [path.join(path.sep, 'nowhere'), onPathDir].join(path.delimiter) }
    expect(locateExecutable({ env, homedir: home, exists: only(onPath) })).toBe(onPath)
  })

  it('fails when nothing is found', () => {
    expect(() => locateExecutable({ env: {}, homedir: home, exists: () => false })).toThrow(notInstalled)
  })
})

describe('buildQueryOptions', () => {
  const abortController = new AbortController()
  const options = buildQueryOptions({
    executablePath: '/x/claude', model: 'm', systemPrompt: 's', cwd: '/w', abortController,
    env: { PATH: 'p', ANTHROPIC_API_KEY: 'k' },
  })

  it('isolates the session from the user configuration', () => {
    expect(options).toMatchObject({
      pathToClaudeCodeExecutable: '/x/claude', model: 'm', systemPrompt: 's', cwd: '/w', abortController,
      tools: [], mcpServers: {}, strictMcpConfig: true, settingSources: [], skills: [], plugins: [],
      permissionMode: 'default', persistSession: false, includePartialMessages: true, title: 'ClanKit',
    })
    expect(options.settings).toEqual({ disableAllHooks: true })
    expect(options.extraArgs).toEqual({ 'disable-slash-commands': null })
  })

  it('cleans the environment it was given', () => {
    expect(options.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(options.env.PATH).toBe('p')
  })

  it('denies every tool call', async () => {
    expect(await options.canUseTool('Bash', {})).toMatchObject({ behavior: 'deny' })
  })
})

describe('loadSdk', () => {
  it('imports the agent SDK', async () => {
    const asked = []
    const sdk = { query() {} }
    expect(await loadSdk(async name => { asked.push(name); return sdk })).toBe(sdk)
    expect(asked).toEqual(['@clankit/claude-subscription-sdk'])
  })

  it('reports a load failure as a failed preflight', async () => {
    await expect(loadSdk(async () => { throw new Error('missing') }))
      .rejects.toMatchObject({ name: 'ClaudeSubscriptionError', code: 'preflight_failed' })
  })
})
