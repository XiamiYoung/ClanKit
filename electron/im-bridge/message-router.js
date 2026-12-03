// electron/im-bridge/message-router.js
'use strict'
const { v4: uuidv4 } = require('uuid')
const { AgentLoop } = require('../agent/agentLoop')
const { withIsolatedAgentLoop } = require('../agent/runIsolatedAgentLoop')

const ds = require('../lib/dataStore')
const { isFileRejection } = require('../agent/historyAttachments')
const { normalizeLoopConfig } = require('../ipc/agentRuntimeUtils')
const ipcAgent = require('../ipc/agent')

// Delegate to dataStore.readJSON so CONFIG_FILE reads transparently decrypt
// safeStorage-protected fields (apiKey, smtp.pass). Other files pass through
// unchanged.
function readJSON(file, fallback) {
  return ds.readJSON(file, fallback)
}

const { getInstance: getChatStore } = require('../chat/ChatStore')
function _chatStore() { return getChatStore(ds.paths().DATA_DIR) }

function loadMessages(chatId) {
  const msgs = _chatStore().getMessages(chatId)
  // Files the model refused are not sent again
  const rejected = new Set()
  let asked = null
  for (const m of msgs) {
    if (m.role === 'user') asked = m
    else if (asked && isFileRejection(m)) rejected.add(asked)
  }
  return msgs
    .filter(m => m.role === 'user' || (m.role === 'assistant' && !m.streaming && m.content))
    .map(m => ({
      role: m.role, content: m.content || '[Image]',
      // Needed to label other speakers and to start at the last compaction checkpoint
      agentId: m.agentId || null, userAgentId: m.userAgentId || null,
      ...(m.attachments && !rejected.has(m) ? { attachments: m.attachments } : {}),
      ...(m.compaction ? { compaction: true, _compactionAgentId: m._compactionAgentId ?? null } : {}),
    }))
}

function appendMessage(chatId, msg) {
  _chatStore().appendMessage(chatId, msg)
}

function finalizeMessage(chatId, msgId, updates) {
  const store = _chatStore()
  const all = store.getMessages(chatId)
  const existing = all.find(m => m.id === msgId)
  if (!existing) return
  store.appendMessage(chatId, { ...existing, ...updates })
}

function removeMessage(chatId, msgId) {
  _chatStore().removeMessage(chatId, msgId)
}

function readAgents() {
  // Schema-agnostic flat list sourced from AgentStore (agents.db).
  const { normalizeAgents } = require('../agent/dataNormalizers')
  return normalizeAgents(ds.readAgentsCompat())
}


function buildLoopConfig(baseConfig, agent) {
  // Use normalizeLoopConfig so provider type resolution (anthropic vs openai-compat)
  // is identical to the chat window path. This fixes OpenRouter models that only
  // support tool use via the OpenAI-compat API, not the Anthropic-format API.
  const cfg = normalizeLoopConfig({ ...baseConfig }, agent.id)
  if (agent.modelId) cfg.customModel = agent.modelId
  return cfg
}

function parseIMAtMentions(text, agents) {
  if (/@all\b/i.test(text)) {
    return { mentionAll: true, matches: [] }
  }

  const mentioned = []
  const mentionRegex = /@([\w\u00C0-\u024F\u4E00-\u9FFF\uAC00-\uD7FF]+)/g
  let m
  while ((m = mentionRegex.exec(text)) !== null) {
    const name = m[1].toLowerCase()
    const found = agents.find(a => a.name.toLowerCase() === name)
    if (found && !mentioned.includes(found.id)) {
      mentioned.push(found.id)
    }
  }

  return { mentionAll: false, matches: mentioned }
}

async function routeMessage({ chatId, userText, displayName, imageAttachment, sendToIM, notifyRenderer }) {
  const now = Date.now()
  const userMsg = {
    id: uuidv4(),
    role: 'user',
    content: userText,
    timestamp: now,
    createdAt: now,
  }
  if (imageAttachment) {
    userMsg.attachments = [{
      id:        uuidv4(),
      name:      imageAttachment.name || 'image.jpg',
      type:      'image',
      mediaType: imageAttachment.mediaType || 'image/jpeg',
      preview:   `data:${imageAttachment.mediaType || 'image/jpeg'};base64,${imageAttachment.base64}`,
    }]
  }
  appendMessage(chatId, userMsg)
  notifyRenderer('im:chat-updated', { chatId })

  // Iron-law three-piece (#B): tell the renderer this chat is now running, so
  // the chat-window UI flips chat.isRunning=true → interrupt button shows up,
  // status badges light up, etc. Paired with im:run-ended in the outer finally.
  notifyRenderer('im:run-started', { chatId })
  // Fresh turn — wipe any stale cancellation from a previous turn so this run
  // doesn't get aborted before the first agent fires.
  ipcAgent.clearChatCancelled(chatId)
  try {
  const config   = readJSON(ds.paths().CONFIG_FILE, {})
  const chat     = _chatStore().getChatMeta(chatId) || { id: chatId }
  const agents = readAgents()

  const agentById = {}
  for (const a of agents) agentById[a.id] = a

  const isGroupChat     = !!(chat.isGroupChat && chat.groupAgentIds && chat.groupAgentIds.length > 0)
  const groupAgentIds = chat.groupAgentIds || []

  let respondingIds = []

  if (isGroupChat) {
    const { mentionAll, matches } = parseIMAtMentions(userText, agents)
    if (mentionAll || matches.length === 0) {
      respondingIds = [...groupAgentIds]
    } else {
      respondingIds = matches.filter(id => groupAgentIds.includes(id))
      if (respondingIds.length === 0) respondingIds = [...groupAgentIds]
    }
  } else {
    const pid = chat.systemAgentId || null
    if (pid && agentById[pid]) {
      respondingIds = [pid]
    } else {
      const defSys = agents.find(a => a.type === 'system' && a.isDefault)
        || agents.find(a => a.type === 'system')
      if (defSys) respondingIds = [defSys.id]
    }
  }

  if (respondingIds.length === 0) {
    await runWithBaseConfig(config, chatId, imageAttachment, sendToIM, notifyRenderer)
    return
  }

  const messages = loadMessages(chatId)

  const baseConfig = {
    ...config,
    agentArtifactsDir:   ds.paths().AGENT_ARTIFACTS_DIR,
    dataPath:            ds.paths().DATA_DIR,
    chatPermissionMode:  'all_permissions',
    chatAllowList:       [],
    chatDangerOverrides: [],
    maxOutputTokens:     Math.min(config.maxOutputTokens || 8192, 8192),
    artifactPath:        config.artifactPath || config.artyfactPath || '',
    skillsPath:          config.skillsPath || '',
    DoCPath:             config.DoCPath || '',
  }

  for (const pid of respondingIds) {
    // One Esc stops the WHOLE fan-out, not just the current agent. agent:stop
    // marks the chat cancelled; this check breaks the for-loop before a new
    // AgentLoop is even constructed for the next agent.
    if (ipcAgent.isChatCancelled(chatId)) break
    const agent = agentById[pid]
    if (!agent) continue

    const loopConfig = buildLoopConfig(baseConfig, agent)

    // Create streaming placeholder on disk + notify UI to create bubble in memory
    const msgId = uuidv4()
    const streamingMsg = {
      id: msgId,
      role: 'assistant',
      content: '',
      agentId: pid,
      streaming: true,
      streamingStartedAt: Date.now(),
      segments: [{ type: 'text', content: '' }],
      timestamp: Date.now(),
      createdAt: Date.now(),
    }
    appendMessage(chatId, streamingMsg)
    notifyRenderer('im:agent-stream-start', { chatId, message: streamingMsg })

    // Honor a stop request that arrived before this loop was created (race:
    // user clicked stop while routeMessage was iterating respondingIds).
    if (ipcAgent.consumePendingStop(chatId)) {
      removeMessage(chatId, msgId)
      notifyRenderer('im:agent-stream-end', { chatId, messageId: msgId, removed: true })
      break
    }

    // Iron-law three-piece (#C in LESSONS.md): every AgentLoop entry point
    // must register + unregister + honor pendingStop. `withIsolatedAgentLoop`
    // owns the register/unregister pair so the contract can't drift.
    const loopKey = `${chatId}:${agent.id}`

    let fullText = ''
    let flushedLen = 0
    const groupPrefix = isGroupChat && respondingIds.length > 1 ? `**${agent.name}**: ` : ''

    // Flush accumulated text to Teams immediately (fire-and-forget)
    const flushPartial = () => {
      const partial = fullText.slice(flushedLen).trim()
      if (partial) {
        flushedLen = fullText.length
        sendToIM(groupPrefix + partial).catch(() => {})
      }
    }

    let activeLoop = null
    try {
      require('../ipc/externalTurn').assertBuiltinRuntime(agent, config)
      await withIsolatedAgentLoop({
        loopConfig,
        registrationKey:  loopKey,
        registrationMeta: { chatId, agentId: agent.id, agentName: agent.name, isGroup: isGroupChat },
        systemAgentId:    agent.id,
      }, async (loop) => {
        activeLoop = loop
        const context = await ipcAgent.buildExternalContext({
          agent, groupIds: isGroupChat ? groupAgentIds : [pid], messages, userId: '__im_user__', config,
        })
        await loop.run(
          context.messages,
          [],
          context.enabledSkills,
          (chunk) => {
            if (chunk.type === 'text') fullText += chunk.text || ''
            // Before a tool runs, send accumulated text to Teams so user sees it immediately
            if (chunk.type === 'tool_call') flushPartial()
            notifyRenderer('im:agent-chunk', { chatId, messageId: msgId, chunk })
          },
          imageAttachment ? [imageAttachment] : [],
          context.agentPrompts,
          context.mcpServers,
          context.httpTools,
          context.ragContext
        )
      })
    } catch (err) {
      const errorCode = ipcAgent.classifyError(err)
      console.error(`[im-bridge] agentLoop error (agent ${agent.name}) [${errorCode}]:`, err.message)
      await sendToIM(`Error: ${err.message}`)
      // Mirror the chat-window error UX: classify the error, set isError +
      // errorCode + errorDetail on the msg. ChatWindow.vue's existing error
      // indicator bar + auth-error hint render off these fields. Don't dump
      // the raw error text into msg.content — that bypasses the structured
      // error widget and looks ugly. Standard path (useChunkHandler.js sets
      // isError only when !hasActivity) — we do the same: keep partial text
      // if any streamed before the error, otherwise mark isError so the red
      // error card shows.
      const updates = {
        streaming: false,
        errorDetail: err.message,
        errorCode,
      }
      if (fullText) {
        updates.content = fullText
        updates.segments = [{ type: 'text', content: fullText }]
      } else {
        updates.isError = true
      }
      finalizeMessage(chatId, msgId, updates)
      notifyRenderer('im:agent-stream-end', {
        chatId, messageId: msgId,
        error: { code: errorCode, detail: err.message, isError: !fullText },
      })
      continue
    } finally {
      // Defensive: flush any hanging permission promises and abort the
      // controller. Helper already unregistered the loop in activeLoops.
      activeLoop?.stop?.()
    }

    // Finalize: replace streaming placeholder with final content
    if (fullText) {
      finalizeMessage(chatId, msgId, {
        content:   fullText,
        streaming: false,
        segments:  [{ type: 'text', content: fullText }],
      })
      notifyRenderer('im:agent-stream-end', { chatId, messageId: msgId })

      // Send any remaining text that wasn't flushed yet
      const remaining = fullText.slice(flushedLen).trim()
      if (remaining) await sendToIM(groupPrefix + remaining)

    } else {
      removeMessage(chatId, msgId)
      notifyRenderer('im:agent-stream-end', { chatId, messageId: msgId, removed: true })
    }
  }
  } finally {
    notifyRenderer('im:run-ended', { chatId })
  }
}

async function runWithBaseConfig(config, chatId, imageAttachment, sendToIM, notifyRenderer) {
  const provider = config.defaultProvider || 'anthropic'
  const loopConfig = {
    ...config,
    agentArtifactsDir:   ds.paths().AGENT_ARTIFACTS_DIR,
    dataPath:            ds.paths().DATA_DIR,
    chatPermissionMode:  'all_permissions',
    chatAllowList:       [],
    chatDangerOverrides: [],
    maxOutputTokens:     Math.min(config.maxOutputTokens || 8192, 8192),
    artifactPath:        config.artifactPath || config.artyfactPath || '',
    skillsPath:          config.skillsPath || '',
    DoCPath:             config.DoCPath || '',
  }

  // Use agentRuntimeUtils for proper provider credential resolution (new providers[] array + legacy fallback)
  const { applyProviderCredsToConfig } = require('../ipc/agentRuntimeUtils')
  applyProviderCredsToConfig(loopConfig, provider)

  const messages = loadMessages(chatId).map(({ role, content }) => ({ role, content }))

  // Create streaming placeholder on disk + notify UI to create bubble in memory
  const msgId = uuidv4()
  const streamingMsg = {
    id: msgId,
    role: 'assistant',
    content: '',
    streaming: true,
    streamingStartedAt: Date.now(),
    segments: [{ type: 'text', content: '' }],
    timestamp: Date.now(),
    createdAt: Date.now(),
  }
  appendMessage(chatId, streamingMsg)
  notifyRenderer('im:agent-stream-start', { chatId, message: streamingMsg })

  // Honor a stop request that arrived before this loop was created.
  if (ipcAgent.consumePendingStop(chatId)) {
    removeMessage(chatId, msgId)
    notifyRenderer('im:agent-stream-end', { chatId, messageId: msgId, removed: true })
    return
  }

  // Iron-law three-piece (#C in LESSONS.md): register/unregister + pendingStop.
  // `withIsolatedAgentLoop` owns the register/unregister pair.
  const loopKey = chatId

  let fullText = ''
  let flushedLen = 0

  const flushPartial = () => {
    const partial = fullText.slice(flushedLen).trim()
    if (partial) {
      flushedLen = fullText.length
      sendToIM(partial).catch(() => {})
    }
  }

  let activeLoop = null
  try {
    await withIsolatedAgentLoop({
      loopConfig,
      registrationKey:  loopKey,
      registrationMeta: { chatId, agentId: null, agentName: null, isGroup: false },
      systemAgentId:    null,
    }, async (loop) => {
      activeLoop = loop
      await loop.run(messages, [], [], (chunk) => {
        if (chunk.type === 'text') fullText += chunk.text || ''
        if (chunk.type === 'tool_call') flushPartial()
        notifyRenderer('im:agent-chunk', { chatId, messageId: msgId, chunk })
      }, imageAttachment ? [imageAttachment] : [], undefined, [], [], null)
    })
  } catch (err) {
    const errorCode = ipcAgent.classifyError(err)
    console.error(`[im-bridge] agentLoop error [${errorCode}]:`, err.message)
    await sendToIM('Error: ' + err.message)
    // Same structured-error UX as the routeMessage catch — see comment there.
    const updates = {
      streaming: false,
      errorDetail: err.message,
      errorCode,
    }
    if (fullText) {
      updates.content = fullText
      updates.segments = [{ type: 'text', content: fullText }]
    } else {
      updates.isError = true
    }
    finalizeMessage(chatId, msgId, updates)
    notifyRenderer('im:agent-stream-end', {
      chatId, messageId: msgId,
      error: { code: errorCode, detail: err.message, isError: !fullText },
    })
    return
  } finally {
    // Defensive: flush hanging permission promises + abort controller.
    activeLoop?.stop?.()
  }

  if (fullText) {
    finalizeMessage(chatId, msgId, {
      content:   fullText,
      streaming: false,
      segments:  [{ type: 'text', content: fullText }],
    })
    const remaining = fullText.slice(flushedLen).trim()
    if (remaining) await sendToIM(remaining)
    notifyRenderer('im:agent-stream-end', { chatId, messageId: msgId })
  } else {
    removeMessage(chatId, msgId)
    notifyRenderer('im:agent-stream-end', { chatId, messageId: msgId, removed: true })
  }
}

module.exports = { routeMessage }
