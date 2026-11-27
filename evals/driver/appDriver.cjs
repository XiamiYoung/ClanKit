/**
 * Runs one scenario through the production `agent:send-message` handler, doing what the renderer
 * does around it: build the history, send, collect chunks, store the messages.
 */
const crypto = require('crypto')
const { createTranscript } = require('./transcript.cjs')

// Tools that reach outside the run directory. They are not offered to the model during evals.
const EXCLUDED_TOOLS = ['execute_shell', 'background_task', 'web_fetch', 'fetch_newsfeed']

/** Preset messages become stored chat messages, in order, before the first real turn. */
function seedMessages(history = [], defaultAgentId, now = Date.now()) {
  return history.map((message, index) => {
    const timestamp = now - (history.length - index) * 1000
    return {
      id: crypto.randomUUID(), role: message.role, content: message.content, timestamp, createdAt: timestamp,
      ...(message.role === 'assistant' ? { agentId: message.agentId || defaultAgentId, streaming: false } : {}),
    }
  })
}

/** What the renderer does when the user presses "compact" while no agent is running. */
async function compact({ invoke, builders, transcript, chat, agentIds, scenario, compactConfig, events, turnIndex }) {
  const isGroup = agentIds.length > 1
  const views = agentIds.map(agentId => ({ agentId, messages: builders.buildCompactionHistory(transcript.messages, agentId) }))
  for (const { agentId, messages } of views) {
    const result = await invoke('agent:compact-standalone', {
      chatId: chat.id, messages, config: compactConfig(agentId), enabledAgents: [], enabledSkills: scenario.skills || [],
    })
    events.push({ turn: turnIndex, type: 'compaction', agentId, success: result?.success === true, summary: result?.assistantContent || '', error: result?.error || null })
    if (!result?.success) continue
    const agentName = isGroup ? scenario.agents.find(agent => agent.id === agentId)?.name || null : null
    const now = Date.now()
    transcript.messages.push(...builders.buildCompactionMessages({
      agentId, agentName, assistantContent: result.assistantContent, tokensBefore: 0, tokensAfter: result.metrics?.inputTokens || 0,
    }).map(message => ({ ...message, id: crypto.randomUUID(), timestamp: now, createdAt: now })))
  }
}

async function runScenario({ invoke, builders, scenario, chat, timeoutMs, modelContextWindows = {}, onTurnSaved, compactConfig = () => ({}) }) {
  const agentIds = scenario.chat.agentIds
  const isGroup = scenario.chat.type === 'group'
  if (isGroup !== agentIds.length > 1) throw new Error(`Chat type "${scenario.chat.type}" does not match ${agentIds.length} agent(s)`)
  // As in the app, system banners are shown but not stored.
  const save = messages => {
    const stored = messages.filter(message => message.role !== 'system')
    if (stored.length) onTurnSaved?.(stored)
  }
  const transcript = createTranscript(seedMessages(scenario.history, agentIds[0]))
  if (transcript.messages.length) save([...transcript.messages])
  const events = []
  const turns = []
  const violations = []
  let outcome = 'completed'
  let error = null
  let stickyTargetIds = []
  let turnIndex = -1

  for (const [stepIndex, step] of scenario.userTurns.entries()) {
    if (step?.compact) {
      const before = transcript.messages.length
      await compact({ invoke, builders, transcript, chat, agentIds, scenario, compactConfig, events, turnIndex: turnIndex + 1 })
      save(transcript.messages.slice(before))
      continue
    }
    turnIndex++
    const userText = typeof step === 'string' ? step : step.text
    const attachments = (step.attachments || []).map((item, index) => ({
      id: `att-${stepIndex}-${index}`, name: item.name, path: item.path || item.name, type: item.type || 'text', content: item.content,
    }))
    const now = Date.now()
    const first = transcript.messages.length
    transcript.messages.push({
      id: crypto.randomUUID(), role: 'user', content: userText, timestamp: now, createdAt: now,
      ...(attachments.length ? { attachments: attachments.map(({ content, ...meta }) => meta) } : {}),
    })

    let settle
    const finished = new Promise(resolve => { settle = resolve })
    const finish = (result, detail = null) => settle({ outcome: result, error: detail })

    const onSend = (name, data) => {
      if (name !== 'agent:chunk' || data?.chatId !== chat.id) return
      const chunk = data.chunk
      transcript.apply(chunk)
      if (chunk.type === 'tool_call' || chunk.type === 'tool_result') {
        events.push({ turn: turnIndex, type: chunk.type, agentId: chunk.agentId || null, name: chunk.name, toolCallId: chunk.toolCallId, ...(chunk.type === 'tool_call' ? { input: chunk.input } : { result: chunk.result }) })
        if (chunk.type === 'tool_call' && EXCLUDED_TOOLS.includes(chunk.name)) violations.push(chunk.name)
      } else if (chunk.type === 'agent_error') {
        error = chunk.error || chunk.errorCode
      } else if (chunk.type === 'permission_request') {
        events.push({ turn: turnIndex, type: chunk.type, name: chunk.toolName })
        // Like a user clicking "reject": the agent carries on and is graded on what it does next.
        invoke('agent:permission-response', chat.id, undefined, { blockId: chunk.blockId, decision: 'reject' })
          .catch(failure => finish('error', `Could not answer a permission request: ${failure.message}`))
      } else if (chunk.type === 'send_message_complete') {
        stickyTargetIds = chunk.stickyTargetIds || []
        finish(error ? 'error' : 'completed', error)
      } else if (chunk.type === 'send_message_error') {
        finish('error', chunk.error)
      }
    }

    const payload = {
      chatId: chat.id,
      messages: JSON.parse(JSON.stringify(builders.buildApiHistory(transcript.messages))),
      groupIds: agentIds,
      isGroup,
      text: userText,
      pendingAttachments: attachments,
      enabledSkills: scenario.skills || [],
      stickyTargetIds,
      targetChatMeta: builders.buildTargetChatMeta(chat, {
        isGroup,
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
    if (result.outcome === 'timeout') await invoke('agent:stop', chat.id)

    const replies = transcript.messages.slice(first + 1)
    turns.push({
      user: userText,
      response: replies.map(message => message.content).filter(Boolean).join('\n\n'),
      replies: replies.filter(message => message.content).map(message => ({ agentId: message.agentId, content: message.content })),
    })
    save(transcript.messages.slice(first))
    outcome = result.outcome
    error = result.error
    if (outcome !== 'completed') break // later turns would build on a broken reply
  }

  return { outcome, error, response: turns.at(-1)?.response ?? '', turns, events, messages: transcript.messages, violations }
}

module.exports = { runScenario, EXCLUDED_TOOLS }
