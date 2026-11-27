/**
 * Runs one scenario through the production `agent:send-message` handler, doing what the renderer
 * does around it: build the history, send, collect chunks, store the messages.
 */
const crypto = require('crypto')
const { createTranscript } = require('./transcript.cjs')

// Tools that reach outside the run directory. They are not offered to the model during evals.
const EXCLUDED_TOOLS = ['execute_shell', 'background_task', 'web_fetch', 'fetch_newsfeed']

async function runScenario({ invoke, builders, scenario, chat, timeoutMs, modelContextWindows = {}, onTurnSaved }) {
  if (scenario.chat.type !== 'single') throw new Error(`Only single chat scenarios are supported, got "${scenario.chat.type}"`)
  const transcript = createTranscript([])
  const events = []
  const turns = []
  const violations = []
  let outcome = 'completed'
  let error = null
  const agentIds = scenario.chat.agentIds

  for (const [turnIndex, userText] of scenario.userTurns.entries()) {
    const now = Date.now()
    const first = transcript.messages.length
    transcript.messages.push({ id: crypto.randomUUID(), role: 'user', content: userText, timestamp: now, createdAt: now })

    let settle
    const finished = new Promise(resolve => { settle = resolve })
    const finish = (result, detail = null) => settle({ outcome: result, error: detail })

    const onSend = (name, data) => {
      if (name !== 'agent:chunk' || data?.chatId !== chat.id) return
      const chunk = data.chunk
      transcript.apply(chunk)
      if (chunk.type === 'tool_call' || chunk.type === 'tool_result') {
        events.push({ turn: turnIndex, type: chunk.type, name: chunk.name, toolCallId: chunk.toolCallId, ...(chunk.type === 'tool_call' ? { input: chunk.input } : { result: chunk.result }) })
        if (chunk.type === 'tool_call' && EXCLUDED_TOOLS.includes(chunk.name)) violations.push(chunk.name)
      } else if (chunk.type === 'agent_error') {
        error = chunk.error || chunk.errorCode
      } else if (chunk.type === 'permission_request') {
        events.push({ turn: turnIndex, type: chunk.type, name: chunk.toolName })
        invoke('agent:permission-response', chat.id, undefined, { blockId: chunk.blockId, decision: 'reject' })
          .catch(() => {})
          .then(() => finish('permission_requested', `Permission requested for ${chunk.toolName}`))
      } else if (chunk.type === 'send_message_complete') {
        finish(error ? 'error' : 'completed', error)
      } else if (chunk.type === 'send_message_error') {
        finish('error', chunk.error)
      }
    }

    const payload = {
      chatId: chat.id,
      messages: JSON.parse(JSON.stringify(builders.buildApiHistory(transcript.messages))),
      groupIds: agentIds,
      isGroup: false,
      text: userText,
      pendingAttachments: [],
      enabledSkills: [],
      stickyTargetIds: [],
      targetChatMeta: builders.buildTargetChatMeta(chat, {
        isGroup: false,
        activeSystemAgentIds: agentIds,
        aiDocEnabled: chat.mode === 'productivity' && chat.useAiDoc !== false,
        modelContextWindows,
        chatgptContextWindows: {},
      }),
    }

    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ outcome: 'timeout', error: `No completion within ${timeoutMs} ms` }), timeoutMs) })
    let result
    try {
      await invoke('agent:send-message', payload, onSend)
      result = await Promise.race([finished, timeout])
    } finally {
      clearTimeout(timer)
    }
    if (result.outcome === 'timeout' || result.outcome === 'permission_requested') await invoke('agent:stop', chat.id)

    const replies = transcript.messages.slice(first + 1)
    turns.push({ user: userText, response: replies.map(message => message.content).filter(Boolean).join('\n\n') })
    onTurnSaved?.(transcript.messages.slice(first))
    outcome = result.outcome
    error = result.error
    if (outcome !== 'completed') break // later turns would build on a broken reply
  }

  return { outcome, error, response: turns.at(-1)?.response ?? '', turns, events, messages: transcript.messages, violations }
}

module.exports = { runScenario, EXCLUDED_TOOLS }
