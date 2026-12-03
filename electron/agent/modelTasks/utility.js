'use strict'

/** The utility model when it is an external tool, which has no API key to call directly. */

const { isTaskProvider } = require('./textTask')

// Each task starts the tool's program, so bulk work must not start dozens at once.
const MAX_PARALLEL = 3
const LARGE_TASK_TIMEOUT_MS = 10 * 60 * 1000
const JSON_ONLY = 'Reply with the requested JSON only, without code fences or commentary.'

let running = 0
const waiting = []

function externalUtility(config) {
  const utility = config?.utilityModel
  if (!utility?.provider || !utility.model) return null
  const providers = config.providers || []
  const provider = providers.find(item => item.id === utility.provider)
    || providers.find(item => item.type === utility.provider)
  return isTaskProvider(provider) ? { provider, model: utility.model } : null
}

async function withSlot(task) {
  if (running >= MAX_PARALLEL) await new Promise(resolve => waiting.push(resolve))
  else running++
  try {
    return await task()
  } finally {
    // A waiting task takes over this place.
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}

async function runExternalUtility(config, { system, prompt, signal, timeoutMs = LARGE_TASK_TIMEOUT_MS, jsonMode = false }) {
  const { provider, model } = externalUtility(config) || {}
  if (!provider) throw new Error('The utility model is not an external tool provider')
  return withSlot(async () => {
    if (signal?.aborted) throw Object.assign(new Error('Task cancelled'), { name: 'AbortError' })
    const text = await require('./textTask').runExternalTextTask({
      system: [system, jsonMode ? JSON_ONLY : ''].filter(Boolean).join('\n\n'),
      prompt, model, signal, timeoutMs, config: { ...config, providers: [provider] },
    })
    return jsonMode ? text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1') : text
  })
}

module.exports = { externalUtility, runExternalUtility }
