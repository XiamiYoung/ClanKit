'use strict'

/** One text reply from the external tool named by the first provider of the config. */
const DEFAULT_TIMEOUT_MS = 180000

const isTaskProvider = provider => ['claude_code', 'codex'].includes(provider?.type)

async function runExternalTextTask({ system, prompt, model, config = {}, signal, onText, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  // Claude Code can be cut down to text in, text out; Codex runs with the tools it cannot shed.
  if (config.providers?.[0]?.type !== 'codex') {
    return require('./claudeText').runClaudeTextTask({ system, prompt, model, config, signal, onText, timeoutMs })
  }
  const cancelled = () => Object.assign(new Error('Task cancelled'), { name: 'AbortError' })
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A task prompt is required')
  if (signal?.aborted) throw cancelled()
  const task = require('./toolTask').createExternalToolTask({ backend: 'codex', system, prompt, model, config, onText, timeoutMs })
  const stop = () => task.stop()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    return await task.run()
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

module.exports = { runExternalTextTask, isTaskProvider }
