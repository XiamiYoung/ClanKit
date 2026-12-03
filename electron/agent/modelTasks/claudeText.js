'use strict'

const fs = require('fs/promises')
const os = require('os')
const path = require('path')
const { createAcpClient } = require('../external/acpClient')
const { deps: runnerDeps } = require('../external/runner')

const deps = {
  createClient: createAcpClient,
  launchSpec: options => runnerDeps.launchSpec(options),
}

function abortError(message) {
  return Object.assign(new Error(message), { name: 'AbortError' })
}

async function runClaudeTextTask({ system = '', prompt, model, config = {}, signal, onText, timeoutMs = 180000 }) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A task prompt is required')
  if (signal?.aborted) throw abortError('Task cancelled')
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'clankit-model-task-'))
  let client
  let timer
  let onAbort
  let rejectInterrupted
  let session
  let text = ''
  const interrupted = new Promise((_, reject) => {
    rejectInterrupted = reject
    onAbort = () => reject(abortError('Task cancelled'))
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => reject(abortError('Task timed out')), timeoutMs)
  })
  interrupted.catch(() => {})
  const request = (method, params) => Promise.race([client.request(method, params), interrupted])
  try {
    client = deps.createClient({
      ...deps.launchSpec({ backend: 'claude-code', config, route: null }), cwd,
      onRequest: () => {
        rejectInterrupted(new Error('A restricted task requested a tool permission'))
        return { outcome: { outcome: 'cancelled' } }
      },
      onUpdate: params => {
        const update = params?.update
        if (params?.sessionId === session && update?.sessionUpdate === 'tool_call') {
          rejectInterrupted(new Error('A restricted task attempted to use a tool'))
          return
        }
        if (params?.sessionId !== session || update?.sessionUpdate !== 'agent_message_chunk' || update.content?.type !== 'text') return
        const delta = update.content.text || ''
        text += delta
        if (delta) onText?.(delta)
      },
    })
    if (signal?.aborted) throw abortError('Task cancelled')
    await request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    const opened = await request('session/new', {
      cwd, mcpServers: [],
      ...(system ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: system }] } } : {}),
      _meta: { claudeCode: { options: {
        tools: [], settingSources: [], strictMcpConfig: true, skills: [], plugins: [],
        disableAllHooks: true, persistSession: false, additionalDirectories: [],
      } } },
    })
    session = opened.sessionId
    if (!session) throw new Error('Claude did not create a task session')
    if (model) await request('session/set_config_option', { sessionId: session, configId: 'model', value: model })
    const result = await request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text: prompt }] })
    if (result?.stopReason !== 'end_turn') throw new Error(`Task did not complete: ${result?.stopReason || 'unknown'}`)
    return text
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    if (client) await client.kill()
    await fs.rm(cwd, { recursive: true, force: true })
  }
}

module.exports = { runClaudeTextTask, deps }
