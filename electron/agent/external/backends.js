/**
 * The external tools ClanKit can drive: where their program is, which adapter speaks ACP for them,
 * and how their session is resumed in a terminal.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const WIN_CODEX_ARCH = {
  x64: ['codex-win32-x64', 'x86_64-pc-windows-msvc'],
  arm64: ['codex-win32-arm64', 'aarch64-pc-windows-msvc'],
}

function npmCodexBinaries(dir) {
  const [pkg, triple] = WIN_CODEX_ARCH[process.arch] || WIN_CODEX_ARCH.x64
  const binary = ['vendor', triple, 'bin', 'codex.exe']
  return [
    path.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', pkg, ...binary),
    path.join(dir, 'node_modules', '@openai', pkg, ...binary),
  ]
}

const BACKENDS = {
  'claude-code': {
    id: 'claude-code',
    providerType: 'claude_code',
    name: 'Claude Code',
    adapterPackage: '@agentclientprotocol/claude-agent-acp',
    executableEnvName: 'CLAUDE_CODE_EXECUTABLE',
    program: 'claude',
    npmBinaries: dir => [path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')],
    resumeArgs: sessionId => ['--resume', sessionId],
  },
  codex: {
    id: 'codex',
    providerType: 'codex',
    name: 'Codex',
    adapterPackage: '@agentclientprotocol/codex-acp',
    executableEnvName: 'CODEX_PATH',
    program: 'codex',
    npmBinaries: npmCodexBinaries,
    resumeArgs: sessionId => ['resume', sessionId],
  },
}

const isFile = file => { try { return fs.statSync(file).isFile() } catch { return false } }

function findExecutable(backend, config, { env = process.env, homeDir = os.homedir(), platform = process.platform } = {}) {
  const configured = config?.providers?.find(provider => provider.type === backend.providerType)?.settings?.executablePath
  // The setting is the folder that holds the program; the program's own path works too.
  if (configured) return isFile(configured) ? configured : findIn(backend, [configured], platform)

  const pathDirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)
  // A desktop app does not always inherit the shell's PATH, so the usual install folders follow it.
  const extra = platform === 'win32'
    ? [path.join(homeDir, '.local', 'bin'), env.APPDATA && path.join(env.APPDATA, 'npm')]
    : [path.join(homeDir, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin']
  const dirs = [...pathDirs, ...extra.filter(Boolean)]

  return findIn(backend, dirs, platform)
}

function findIn(backend, dirs, platform) {
  for (const dir of dirs) {
    const candidates = platform === 'win32'
      // Only real programs: the npm .cmd shims cannot be started without a shell.
      ? [path.join(dir, `${backend.program}.exe`), ...backend.npmBinaries(dir)]
      : [path.join(dir, backend.program)]
    const found = candidates.find(isFile)
    if (found) return found
  }
  return null
}

/** The adapter's entry script, from CLANKIT_ACP_MODULES (a node_modules folder) or the app's own. */
function resolveAdapterEntry(backend, env = process.env) {
  const roots = env.CLANKIT_ACP_MODULES ? [env.CLANKIT_ACP_MODULES] : module.paths
  for (const root of roots) {
    const entry = path.join(root, backend.adapterPackage, 'dist', 'index.js')
    if (isFile(entry)) return unpacked(entry)
  }
  return null
}

/** Files run by a separate process must be read from outside the packaged archive. */
const unpacked = file => file.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')

function getBackend(id) {
  const backend = BACKENDS[id]
  if (!backend) throw Object.assign(new Error(`Unknown external agent: ${id}`), { code: 'unknown' })
  return {
    ...backend,
    adapterEntry: env => resolveAdapterEntry(backend, env),
    locateExecutable: (config, options) => findExecutable(backend, config, options),
    resumeCommand: sessionId => [backend.program, ...backend.resumeArgs(sessionId)].join(' '),
  }
}

/** The environment of a child tool, without what a surrounding Claude Code session put there. */
function cleanEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env)
    .filter(([key]) => !/^CLAUDE(CODE|_CODE_(?!EXECUTABLE)|_AGENT|_EFFORT|_PID)/i.test(key)))
}

module.exports = { getBackend, cleanEnv, unpacked }
