'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { ERROR_CODES } = require('./constants')
const { ClaudeSubscriptionError } = require('./errors')

// The SDK lives in a local package so that its dependencies stay apart from the app's.
const SDK_PACKAGE = '@clankit/claude-subscription-sdk'

/**
 * Path of the Claude Code program the user installed. A configured path never falls back.
 */
function locateExecutable({ executablePath, env = process.env, homedir = os.homedir(), exists = fs.existsSync } = {}) {
  const missing = message => new ClaudeSubscriptionError(ERROR_CODES.NOT_INSTALLED, message)
  if (executablePath) {
    if (exists(executablePath)) return executablePath
    throw missing(`No program at the configured path: ${executablePath}`)
  }
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const searchPath = String(env.PATH ?? env.Path ?? '')
  const directories = [path.join(homedir, '.local', 'bin'), ...searchPath.split(path.delimiter).filter(Boolean)]
  const found = directories.map(directory => path.join(directory, name)).find(candidate => exists(candidate))
  if (found) return found
  throw missing('Claude is not installed on this computer.')
}

/**
 * Environment of the child process. Inherited Anthropic and Claude variables could switch the
 * session to metered billing, so only the config directory is kept. The `env` block of the user's
 * global Claude config is deliberately left alone, as in the terminal.
 */
function buildChildEnv(env) {
  const kept = Object.entries(env).filter(([key]) =>
    key.toUpperCase() === 'CLAUDE_CONFIG_DIR' || !/^(ANTHROPIC|CLAUDE)/i.test(key))
  return {
    ...Object.fromEntries(kept),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }
}

/** Options of a session with no tools and nothing loaded from the user's Claude configuration. */
function buildQueryOptions({ executablePath, model, systemPrompt, cwd, env, abortController }) {
  return {
    pathToClaudeCodeExecutable: executablePath,
    model,
    systemPrompt,
    cwd,
    env: buildChildEnv(env),
    abortController,
    // A fixed title stops the extra model request that names each new session.
    title: 'ClanKit',
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    skills: [],
    plugins: [],
    settings: { disableAllHooks: true },
    extraArgs: { 'disable-slash-commands': null },
    permissionMode: 'default',
    persistSession: false,
    includePartialMessages: true,
    canUseTool: async () => ({ behavior: 'deny', message: 'Tools are not available in this chat.' }),
  }
}

/** The SDK is an ES module, so it is imported on demand. */
async function loadSdk(importer = name => import(name)) {
  try {
    return await importer(SDK_PACKAGE)
  } catch (error) {
    throw new ClaudeSubscriptionError(ERROR_CODES.PREFLIGHT_FAILED, `Could not load the Claude Agent SDK: ${error.message}`)
  }
}

/**
 * Starts a session with an input stream that stays empty until `push` is called, so that the
 * account can be checked before anything is sent.
 */
function openSession({ sdk, options }) {
  const queue = []
  let wake = null
  let closed = false
  const input = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (queue.length) yield queue.shift()
        if (closed) return
        await new Promise(resolve => { wake = resolve })
      }
    },
  }
  const query = sdk.query({ prompt: input, options })
  return {
    query,
    push(message) {
      queue.push({ type: 'user', message, parent_tool_use_id: null })
      wake?.()
    },
    close() {
      if (closed) return
      closed = true
      wake?.()
      query.close?.()
    },
  }
}

module.exports = { locateExecutable, buildChildEnv, buildQueryOptions, loadSdk, openSession }
