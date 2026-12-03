'use strict'

/**
 * A model task on an external tool, in an empty temporary folder, with at most one ClanKit tool. On
 * Claude Code the native tools, settings, MCP servers, Skills and hooks stay off. Codex runs
 * read-only with native MCP servers and Skills off; its other built-in abilities remain.
 */
const fs = require('fs/promises')
const os = require('os')
const path = require('path')

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000

const deps = {
  createRunner: options => require('../external').createExternalRunner(options),
}

const abortError = () => Object.assign(new Error('Task cancelled'), { name: 'AbortError' })

function createExternalToolTask({ backend = 'claude-code', system, prompt, model, config, tool, onAction, onText, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  let runner = null
  let stopped = false
  let timedOut = false
  let failure = null
  let text = ''
  // Calls can arrive in parallel; the tool is written for one call at a time.
  let queue = Promise.resolve()

  const bridged = tool && {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.schema(),
    preApproved: true,
    execute(toolCallId, args) {
      const call = queue.then(() => {
        if (stopped) throw abortError()
        onAction?.(args?.operation || tool.name)
        return tool.execute(toolCallId, args)
      })
      queue = call.catch(() => {})
      return call
    },
  }

  function stop() {
    if (stopped) return
    stopped = true
    runner?.stop()
  }

  async function run() {
    if (stopped) throw abortError()
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'clankit-tool-task-'))
    let timer
    try {
      runner = deps.createRunner({
        backend, cwd, model, systemPrompt: system, config, restrictedTask: true, bridgeTools: bridged ? [bridged] : [],
        onChunk: chunk => {
          if (chunk.type === 'text') {
            text += chunk.text || ''
            if (chunk.text) onText?.(chunk.text)
          }
          if (chunk.type === 'agent_error') failure = Object.assign(new Error(chunk.error), { code: chunk.errorCode })
        },
      })
      if (stopped) throw abortError()
      timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
      await runner.open()
      if (stopped) throw abortError()
      const { stopReason } = await runner.prompt(prompt, [])
      if (failure) throw failure
      if (timedOut) throw new Error('Task timed out')
      if (stopped) throw abortError()
      if (stopReason === 'max_tokens') throw Object.assign(new Error('The model reached its output token limit'), { code: 'output_truncated' })
      if (stopReason !== 'end_turn') throw new Error(`Task did not complete: ${stopReason}`)
      return text.trim()
    } catch (error) {
      if (failure) throw failure
      if (timedOut) throw new Error('Task timed out')
      if (stopped) throw abortError()
      throw error
    } finally {
      clearTimeout(timer)
      // No call may start after this, and a started write finishes before the caller continues.
      stopped = true
      await queue
      await runner?.dispose().catch(() => {})
      await fs.rm(cwd, { recursive: true, force: true }).catch(() => {})
    }
  }

  return { run, stop }
}

module.exports = { createExternalToolTask, deps }
