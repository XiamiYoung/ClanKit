'use strict'

const fs = require('fs')
const os = require('os')
const { execFile } = require('child_process')
const { ERROR_CODES } = require('./constants')
const { ClaudeSubscriptionError } = require('./errors')
const runtime = require('./runtime')

// Only plan names that have been observed are accepted; add one after seeing it.
const KNOWN_SUBSCRIPTIONS = new Set(['Claude Pro'])
const MIN_VERSION = [2, 1, 332]
const ACCOUNT_TIMEOUT_MS = 30000
const VERSION_TIMEOUT_MS = 15000

const fail = (code, message) => new ClaudeSubscriptionError(code, message)
const noApiKey = source => !source || source === 'none'

/** Throws unless the account is a known subscription talking to Anthropic without an API key. */
function checkAccount(info) {
  const { apiProvider, subscriptionType, apiKeySource } = info ?? {}
  if (apiProvider === 'firstParty' && !subscriptionType && noApiKey(apiKeySource)) {
    throw fail(ERROR_CODES.NOT_SIGNED_IN, 'Claude is not signed in on this computer.')
  }
  if (apiProvider !== 'firstParty' || !noApiKey(apiKeySource) || !KNOWN_SUBSCRIPTIONS.has(subscriptionType)) {
    throw fail(ERROR_CODES.NOT_SUBSCRIPTION,
      `Not a supported Claude subscription (provider: ${apiProvider ?? 'unknown'}, plan: ${subscriptionType ?? 'none'}, key source: ${apiKeySource ?? 'none'}).`)
  }
}

/** Second check on the session's init message. The request may already be on its way by then. */
function checkInit(init, expectedTools) {
  if (init.apiKeySource !== 'none') {
    throw fail(ERROR_CODES.POST_CHECK_FAILED, `The session uses an API key (${init.apiKeySource ?? 'unknown source'}).`)
  }
  const actual = [...(init.tools ?? [])].sort().join('\n')
  if (actual !== [...expectedTools].sort().join('\n')) {
    throw fail(ERROR_CODES.POST_CHECK_FAILED, 'The session offers a different set of tools than ClanKit provided.')
  }
}

function readVersion(executablePath, env) {
  return new Promise((resolve, reject) => {
    execFile(executablePath, ['--version'], { env: runtime.buildChildEnv(env), timeout: VERSION_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => error ? reject(error) : resolve(stdout))
  })
}

/** Returns the program version, rejecting versions older than the tested one. */
async function checkVersion({ executablePath, env, getVersion = readVersion }) {
  let output
  try {
    output = await getVersion(executablePath, env)
  } catch (error) {
    throw fail(ERROR_CODES.PREFLIGHT_FAILED, `Could not read the Claude version: ${error.message}`)
  }
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(output))
  if (!match) throw fail(ERROR_CODES.PREFLIGHT_FAILED, 'Could not read the Claude version.')
  const parts = match.slice(1).map(Number)
  const index = parts.findIndex((part, i) => part !== MIN_VERSION[i])
  if (index !== -1 && parts[index] < MIN_VERSION[index]) {
    throw fail(ERROR_CODES.VERSION_UNSUPPORTED, `Claude ${match[0]} is too old; ${MIN_VERSION.join('.')} or later is required.`)
  }
  return match[0]
}

/** Waits for a control request of a session, turning errors and silence into a failed preflight. */
async function ask(request, what) {
  let timer
  try {
    return await Promise.race([
      request(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), ACCOUNT_TIMEOUT_MS)
      }),
    ])
  } catch (error) {
    throw fail(ERROR_CODES.PREFLIGHT_FAILED, `Could not read the ${what}: ${error.message}`)
  } finally {
    clearTimeout(timer)
  }
}

/** Opens a session that never receives a message, runs `use` on it and closes it. */
async function withIdleSession({ executablePath, sdk, env }, use) {
  const session = runtime.openSession({
    sdk,
    options: runtime.buildQueryOptions({
      executablePath, systemPrompt: '', cwd: os.tmpdir(), env, abortController: new AbortController(),
    }),
  })
  try {
    return await use(session.query)
  } finally {
    session.close()
  }
}

const locate = (executablePath, env) => runtime.locateExecutable({ executablePath, env, exists: fs.existsSync })

/** Checks the program and the signed-in account without sending anything to a model. */
async function runPreflight({ executablePath, sdk, env = process.env, getVersion } = {}) {
  const program = locate(executablePath, env)
  const version = await checkVersion({ executablePath: program, env, getVersion })
  const loaded = sdk ?? await runtime.loadSdk()
  return withIdleSession({ executablePath: program, sdk: loaded, env }, async query => {
    const account = await ask(() => query.accountInfo(), 'Claude account')
    checkAccount(account)
    return { executablePath: program, version, subscriptionType: account.subscriptionType }
  })
}

async function listModels({ executablePath, sdk, env = process.env } = {}) {
  const program = locate(executablePath, env)
  const loaded = sdk ?? await runtime.loadSdk()
  return withIdleSession({ executablePath: program, sdk: loaded, env }, async query => {
    const models = await ask(() => query.supportedModels(), 'model list')
    return models.map(model => ({ id: model.value, name: model.displayName }))
  })
}

module.exports = { checkAccount, checkInit, checkVersion, ask, runPreflight, listModels }
