'use strict'

const os = require('os')
const { ERROR_CODES } = require('./constants')
const { ClaudeSubscriptionError } = require('./errors')
const runtime = require('./runtime')
const { checkAccount, checkInit, checkVersion, ask } = require('./preflight')
const { renderTurn } = require('./history')
const { createChunkMapper } = require('./chunkMap')

// A session without network can stay silent forever.
const SILENCE_TIMEOUT_MS = 90000
const INTERRUPT_TIMEOUT_MS = 5000
const SILENT = Symbol('silent')
const STOPPED = Symbol('stopped')

const ASSISTANT_ERRORS = {
  rate_limit: ERROR_CODES.USAGE_LIMIT,
  authentication_failed: ERROR_CODES.NOT_SIGNED_IN,
  model_not_found: ERROR_CODES.MODEL_UNAVAILABLE,
  overloaded: ERROR_CODES.OVERLOADED,
}

function turnError(assistantError, rateLimit, detail) {
  const code = ASSISTANT_ERRORS[assistantError]
    ?? (rateLimit?.status === 'rejected' ? ERROR_CODES.USAGE_LIMIT : ERROR_CODES.UNKNOWN)
  const message = String(detail || assistantError || 'Claude did not complete the answer.').slice(0, 300)
  return new ClaudeSubscriptionError(code, message,
    { resetsAt: code === ERROR_CODES.USAGE_LIMIT ? rateLimit?.resetsAt : undefined })
}

/** The next SDK message, unless the turn is stopped or nothing arrives in time. */
async function nextMessage(iterator, stopped) {
  let timer
  try {
    return await Promise.race([
      iterator.next(),
      stopped,
      new Promise(resolve => { timer = setTimeout(resolve, SILENCE_TIMEOUT_MS, SILENT) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Runs one turn on the user's Claude subscription: check the account, send the history as one
 * message, stream the answer. Stopping through `signal` resolves with what has arrived.
 */
async function runTurn({ executablePath, model, cwd, systemPrompt, messages, onChunk, signal, sdk, env = process.env, getVersion }) {
  const mapper = createChunkMapper()
  if (signal?.aborted) return mapper.result()

  const message = renderTurn(messages)
  const program = runtime.locateExecutable({ executablePath, env })
  await checkVersion({ executablePath: program, env, getVersion })
  const loaded = sdk ?? await runtime.loadSdk()
  if (signal?.aborted) return mapper.result()

  const abortController = new AbortController()
  const session = runtime.openSession({
    sdk: loaded,
    options: runtime.buildQueryOptions({ executablePath: program, model, systemPrompt, cwd, env, abortController }),
  })

  let sent = false
  let giveUp
  let killTimer
  const stopped = new Promise(resolve => { giveUp = () => resolve(STOPPED) })
  const onAbort = () => {
    if (!sent) return giveUp()
    // Ask the turn to end, and kill the process if it does not.
    Promise.resolve(session.query.interrupt()).catch(() => {})
    killTimer = setTimeout(() => {
      abortController.abort()
      giveUp()
    }, INTERRUPT_TIMEOUT_MS)
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  let assistantError
  let rateLimit
  let overageAnnounced = false
  try {
    const account = await Promise.race([ask(() => session.query.accountInfo(), 'Claude account'), stopped])
    if (signal?.aborted) return mapper.result()
    checkAccount(account)

    session.push(message)
    sent = true
    const iterator = session.query[Symbol.asyncIterator]()
    for (;;) {
      const step = await nextMessage(iterator, stopped)
      if (step === STOPPED) break
      if (step === SILENT) throw new ClaudeSubscriptionError(ERROR_CODES.UNKNOWN, 'Claude sent nothing for 90 seconds.')
      if (step.done) {
        if (signal?.aborted) break
        throw turnError(assistantError, rateLimit, 'The session ended without an answer.')
      }

      const event = step.value
      if (event.type === 'system' && event.subtype === 'init' && !signal?.aborted) checkInit(event, [])
      if (event.type === 'rate_limit_event') {
        rateLimit = event.rate_limit_info
        if (rateLimit.isUsingOverage && !overageAnnounced) {
          overageAnnounced = true
          onChunk({ type: 'subscription_overage' })
        }
      }
      if (event.type === 'assistant' && !event.parent_tool_use_id && event.error) assistantError = event.error
      for (const chunk of mapper.push(event)) onChunk(chunk)
      if (event.type === 'result') {
        // A failed request can end with subtype "success" and is_error set.
        if (!signal?.aborted && (event.is_error || event.subtype !== 'success')) {
          throw turnError(assistantError, rateLimit, event.result || event.errors?.join('; '))
        }
        break
      }
    }
    return mapper.result()
  } catch (error) {
    if (signal?.aborted) return mapper.result()
    abortController.abort()
    if (error instanceof ClaudeSubscriptionError) throw error
    throw turnError(assistantError, rateLimit, error.message)
  } finally {
    clearTimeout(killTimer)
    signal?.removeEventListener('abort', onAbort)
    session.close()
  }
}

/**
 * Proves that the subscription can answer, by sending one very short message. It uses a little of
 * the plan's quota, so it only runs when the user asks for it.
 */
async function runTestMessage({ executablePath, model, cwd = os.tmpdir(), signal, sdk, env, getVersion }) {
  if (!model) throw new ClaudeSubscriptionError(ERROR_CODES.MODEL_UNAVAILABLE, 'Choose a model to test.')
  let overage = false
  const result = await runTurn({
    executablePath, model, cwd, signal, sdk, env, getVersion,
    systemPrompt: 'This is a connection test. Reply with OK.',
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    onChunk: chunk => { if (chunk.type === 'subscription_overage') overage = true },
  })
  return { ...result, overage }
}

module.exports = { runTurn, runTestMessage }
