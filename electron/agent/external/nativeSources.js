'use strict'

/**
 * The external tool's own MCP servers and skills: reading what is in effect through the tool's
 * local listing commands (no model turn), and switching them off for one session without touching
 * the user's configuration.
 */
const { execFile } = require('child_process')

const STATUSES = { Failed: 'failed', 'Needs authentication': 'needs-auth', Connecting: 'connecting', Connected: 'connected' }

const deps = {
  codexServers: ({ executable, cwd }) => new Promise((resolve, reject) => {
    execFile(executable, ['mcp', 'list', '--json'], { cwd, timeout: 30000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(error)
      try { resolve(JSON.parse(stdout)) } catch (parseError) { reject(parseError) }
    })
  }),
}

/** The servers in an `/mcp` reply, or null when the reply is not understood completely. */
function parseMcpList(text) {
  if (/^\s*No MCP servers are configured\./.test(text)) return []
  const total = /\*\*MCP servers:\*\* (\d+)/.exec(text)
  if (!total) return null
  const servers = []
  let status = null
  for (const line of text.split(/\r?\n/)) {
    const disabled = /^\*\*Disabled:\*\*(.*)$/.exec(line)
    if (disabled) {
      for (const match of disabled[1].matchAll(/`([^`]+)`/g)) servers.push({ name: match[1], status: 'disabled' })
      status = null
      continue
    }
    const group = /^\*\*([^*:]+)\*\*$/.exec(line)
    if (group) { status = STATUSES[group[1]] || group[1].toLowerCase(); continue }
    const item = status && /^- `([^`]+)`/.exec(line)
    if (item) servers.push({ name: item[1], status })
  }
  return servers.length === Number(total[1]) ? servers : null
}

/** The skill names in a Codex `/skills` reply, or null when the reply is not understood. */
function parseSkillList(text) {
  if (/^\s*No skills configured\./.test(text)) return []
  if (!/^\s*Available skills:/.test(text)) return null
  return text.split(/\r?\n/).filter(line => line.startsWith('- ')).map(line => line.slice(2).split(': ')[0].trim())
}

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)

function mergeConfig(base, add) {
  const merged = { ...base }
  for (const [key, value] of Object.entries(add)) merged[key] = isObject(value) && isObject(merged[key]) ? mergeConfig(merged[key], value) : value
  return merged
}

/** Session-only Codex settings that switch native sources off, or null when both stay on. */
async function codexOverrides({ nativeMcp, nativeSkills, executable, cwd }) {
  if (nativeMcp && nativeSkills) return null
  const overrides = {}
  if (!nativeSkills) overrides.skills = { include_instructions: false, bundled: { enabled: false } }
  if (!nativeMcp) {
    let servers
    try {
      servers = await deps.codexServers({ executable, cwd })
      overrides.features = { apps: false }
      // Codex rejects a server entry without its transport, so each one is repeated.
      overrides.mcp_servers = Object.fromEntries(servers.map(({ name, transport }) => [name, {
        ...(transport.type === 'stdio' ? { command: transport.command, args: transport.args || [] } : { url: transport.url }),
        enabled: false,
      }]))
    } catch (error) {
      throw Object.assign(new Error(`Native MCP servers could not be disabled: the Codex configuration could not be read. ${error.message}`), { code: 'native_mcp_unsupported' })
    }
  }
  return overrides
}

const isSkillCommand = command => command?._meta?.jetbrains?.air?.kind === 'skill'
const section = (key, list) => ({ state: list ? 'ok' : 'unknown', [key]: list || [] })

/** What is in effect for a new session in `cwd`: {mcp: {state, servers}, skills: {state, names}}. */
async function discoverNativeSources({ backend, cwd, config, nativeMcp, nativeSkills, createRunner, commandWaitMs = 10000 }) {
  let received
  const commands = new Promise(resolve => { received = resolve })
  const runner = createRunner({ backend, cwd, config, nativeMcp, nativeSkills, discovery: true, onCommands: received })
  const read = async (key, task) => {
    try { return section(key, await task()) } catch { return { state: 'failed', [key]: [] } }
  }
  let timer
  try {
    await runner.open()
    const mcp = nativeMcp
      ? await read('servers', async () => parseMcpList(await runner.listing('/mcp')))
      : { state: 'off', servers: [] }
    let skills = { state: 'off', names: [] }
    if (nativeSkills) {
      skills = await read('names', async () => {
        if (backend === 'codex') return parseSkillList(await runner.listing('/skills'))
        const listed = await Promise.race([commands, new Promise(resolve => { timer = setTimeout(resolve, commandWaitMs) })])
        return listed ? listed.filter(isSkillCommand).map(command => command.name) : null
      })
    }
    return { mcp, skills }
  } finally {
    clearTimeout(timer)
    await runner.dispose().catch(() => {})
  }
}

module.exports = { parseMcpList, parseSkillList, codexOverrides, mergeConfig, discoverNativeSources, deps }
