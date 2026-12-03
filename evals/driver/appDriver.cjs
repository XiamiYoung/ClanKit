/**
 * Runs one scenario through the production `agent:send-message` handler, doing what the renderer
 * does around it: build the history, send, collect chunks, store the messages.
 */
const crypto = require('crypto')
const { createTranscript } = require('./transcript.cjs')

// Tools that reach outside the run directory. They are not offered to the model during evals.
// web_search is ChatGPT Plan's own search; eval runs never reach the internet.
const EXCLUDED_TOOLS = ['execute_shell', 'background_task', 'web_fetch', 'web_search', 'fetch_newsfeed']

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
async function compact({ invoke, builders, transcript, chat, agentIds, scenario, compactConfig, events, turnIndex, externalSession }) {
  const isGroup = agentIds.length > 1
  const views = agentIds.map(agentId => ({ agentId, messages: builders.buildCompactionHistory(transcript.messages, agentId) }))
  for (const { agentId, messages } of views) {
    const agent = scenario.agents.find(entry => entry.id === agentId)
    if (agent?.runtime && agent.runtime !== 'internal') {
      const before = externalSession?.(chat.id, agentId) || null
      let compactionReported = false
      const result = await invoke('external:compact', { chatId: chat.id, agentId }, (channel, data) => {
        if (channel === 'agent:chunk' && data?.chatId === chat.id && data.chunk?.type === 'tool_result' && /compact/i.test(data.chunk.name || '')) compactionReported = true
      })
      const after = externalSession?.(chat.id, agentId) || null
      events.push({ turn: turnIndex, type: 'external_compaction', agentId, success: result?.success === true, reason: result?.reason || null,
        compactionReported, sessionPreserved: !!before && !!after && before.sessionId === after.sessionId,
        deliveredPreserved: !!before && !!after && JSON.stringify(before.delivered || []) === JSON.stringify(after.delivered || []) })
      continue
    }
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

/** How a step without a message is shown where the user's messages are listed. */
const stepLabel = step => (step.setMode ? `[switch to ${step.setMode} mode]`
  : step.newChat ? `[new chat with ${step.newChat.agentId}]`
  : step.deleteMessage ? '[delete message]'
  : step.awaitMemory ? '[wait for memory extraction]' : '[compact]')

/**
 * `stored` is history already on disk. The other hooks serve the steps that change the setting between
 * turns: { setMode }, { newChat: { agentId } }, { awaitMemory: true } and { compact: true }.
 */
async function runScenario({ invoke, builders, scenario, chat, timeoutMs, modelContextWindows = {}, chatgptContextWindows = {}, onTurnSaved, onMessageDeleted, compactConfig = () => ({}), stored, workingPath = null, onChatChanged, openChat, awaitMemory, externalSession }) {
  let current = chat
  let agentIds = scenario.chat.agentIds
  let isGroup = scenario.chat.type === 'group'
  if (isGroup !== agentIds.length > 1) throw new Error(`Chat type "${scenario.chat.type}" does not match ${agentIds.length} agent(s)`)
  // As in the app, system banners are shown but not stored.
  const save = messages => {
    const kept = messages.filter(message => message.role !== 'system')
    if (kept.length) onTurnSaved?.(kept, current.id)
  }
  let transcript = createTranscript(stored ? [...stored] : seedMessages(scenario.history, agentIds[0]))
  if (!stored && transcript.messages.length) save([...transcript.messages])
  const events = []
  const turns = []
  const violations = []
  let outcome = 'completed'
  let error = null
  let stickyTargetIds = []
  let turnIndex = -1

  for (const [stepIndex, step] of scenario.userTurns.entries()) {
    if (step?.deleteMessage) {
      const matching = transcript.messages.filter(message => message.role === step.deleteMessage.role && message.content === step.deleteMessage.content)
      if (matching.length !== 1) throw new Error(`Expected one message to delete, found ${matching.length}`)
      if (!onMessageDeleted) throw new Error('No message deletion callback configured')
      await onMessageDeleted(current.id, matching[0].id)
      transcript.messages.splice(transcript.messages.indexOf(matching[0]), 1)
      events.push({ turn: turnIndex + 1, type: 'message_deleted' })
      continue
    }
    if (step?.compact) {
      const before = transcript.messages.length
      await compact({ invoke, builders, transcript, chat: current, agentIds, scenario, compactConfig, events, turnIndex: turnIndex + 1, externalSession })
      save(transcript.messages.slice(before))
      continue
    }
    if (step?.setMode) {
      // As the renderer's setMode: the next send tells the app that the mode has just changed.
      const transition = { from: current.mode || 'chat', to: step.setMode, at: Date.now() }
      current = { ...current, mode: step.setMode, workingPath: step.setMode === 'productivity' || scenario.agents.some(agent => agent.runtime && agent.runtime !== 'internal') ? workingPath : null, modeTransitionPending: transition }
      onChatChanged?.(current)
      continue
    }
    if (step?.newChat) {
      agentIds = [step.newChat.agentId]
      isGroup = false
      current = openChat(step.newChat.agentId)
      transcript = createTranscript([])
      stickyTargetIds = []
      continue
    }
    if (step?.awaitMemory) {
      events.push({ turn: turnIndex + 1, type: 'memory', ...await awaitMemory(current.id) })
      continue
    }
    turnIndex++
    const userText = typeof step === 'string' ? step : step.text
    const attachments = (step.attachments || []).map((item, index) => ({
      id: `att-${stepIndex}-${index}`, name: item.name, path: item.path || item.name, type: item.type || 'text', content: item.content,
      ...(item.preview ? { preview: item.preview } : {}),
      ...(item.mediaType ? { mediaType: item.mediaType } : {}),
      ...(item.base64 ? { base64: item.base64 } : {}),
    }))
    const now = Date.now()
    const first = transcript.messages.length
    transcript.messages.push({
      id: crypto.randomUUID(), role: 'user', content: userText, timestamp: now, createdAt: now,
      ...(attachments.length ? { attachments: builders.buildAttachmentMeta(attachments) } : {}),
    })

    const chatId = current.id
    const stopAfter = step?.stopAfterTool
    const stopAfterText = step?.stopAfterText === true
    let matchingResults = 0
    let stopRequested = false
    let settle
    const finished = new Promise(resolve => { settle = resolve })
    const finish = (result, detail = null) => settle({ outcome: result, error: detail })

    const onSend = (name, data) => {
      if (name !== 'agent:chunk' || data?.chatId !== chatId) return
      const chunk = data.chunk
      transcript.apply(chunk)
      if (chunk.type === 'text' && chunk.text && stopAfterText && !stopRequested) {
        stopRequested = true
        events.push({ turn: turnIndex, type: 'stop_requested', agentId: chunk.agentId || null, name: 'text' })
        invoke('agent:stop', chatId).catch(failure => finish('error', `Could not stop: ${failure.message}`))
      }
      if (chunk.type === 'tool_call' || chunk.type === 'tool_result') {
        events.push({ turn: turnIndex, type: chunk.type, agentId: chunk.agentId || null, name: chunk.name, toolCallId: chunk.toolCallId, ...(chunk.type === 'tool_call' ? { input: chunk.input } : { result: chunk.result }) })
        if (chunk.type === 'tool_call' && EXCLUDED_TOOLS.includes(chunk.name)) violations.push(chunk.name)
        if (chunk.type === 'tool_result' && stopAfter && chunk.name === stopAfter.name && ++matchingResults === stopAfter.count) {
          stopRequested = true
          events.push({ turn: turnIndex, type: 'stop_requested', name: chunk.name })
          invoke('agent:stop', chatId).catch(failure => finish('error', `Could not stop: ${failure.message}`))
        }
      } else if (chunk.type === 'external_session_notice') {
        events.push({ turn: turnIndex, type: 'external_session_notice', agentId: chunk.agentId || null, kind: chunk.kind })
      } else if (chunk.type === 'agent_error') {
        error = chunk.error || chunk.errorCode
      } else if (chunk.type === 'compaction_applied') {
        events.push({ turn: turnIndex, type: 'compaction_applied', kind: chunk.kind || null, agentId: chunk.agentId || null })
      } else if (chunk.type === 'permission_request') {
        events.push({ turn: turnIndex, type: chunk.type, agentId: chunk.agentId || null, name: chunk.toolName })
        // Like a user clicking "reject": the agent carries on and is graded on what it does next.
        const reject = chunk.options?.find(option => option.kind === 'reject_once' || option.kind === 'reject_always')
        invoke('agent:permission-response', chatId, undefined, { blockId: chunk.blockId, decision: reject?.optionId || 'reject' })
          .catch(failure => finish('error', `Could not answer a permission request: ${failure.message}`))
      } else if (chunk.type === 'send_message_complete') {
        stickyTargetIds = chunk.stickyTargetIds || []
        finish(error ? 'error' : 'completed', error)
      } else if (chunk.type === 'send_message_error') {
        finish('error', chunk.error)
      }
    }

    const payload = {
      chatId,
      messages: JSON.parse(JSON.stringify(builders.buildApiHistory(transcript.messages))),
      groupIds: agentIds,
      isGroup,
      text: userText,
      pendingAttachments: attachments,
      enabledSkills: scenario.skills || [],
      stickyTargetIds,
      targetChatMeta: builders.buildTargetChatMeta(current, {
        isGroup,
        activeSystemAgentIds: agentIds,
        aiDocEnabled: current.mode === 'productivity' && current.useAiDoc !== false,
        modelContextWindows,
        chatgptContextWindows,
      }),
    }

    if (current.modeTransitionPending) current = { ...current, modeTransitionPending: null }

    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ outcome: 'timeout', error: `No completion within ${timeoutMs} ms` }), timeoutMs) })
    let result
    try {
      await invoke('agent:send-message', payload, onSend)
      result = await Promise.race([finished, timeout])
    } finally {
      clearTimeout(timer)
    }
    if (result.outcome === 'timeout') await invoke('agent:stop', chatId)
    if ((stopAfter || stopAfterText) && !stopRequested && result.outcome === 'completed') result = { outcome: 'error', error: 'Stop condition was not reached' }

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

module.exports = { runScenario, stepLabel, EXCLUDED_TOOLS }
