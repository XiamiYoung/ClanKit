/**
 * Turns of members driven by an external tool (Claude Code, Codex). The tool's native session already
 * holds everything it was sent before and everything it said, so a turn carries only the messages it
 * has not seen.
 */
const crypto = require('crypto')
const fs = require('fs')
const { createSessionStore } = require('../agent/external/sessionStore')

const MAX_DELIVERED = 1000
// By provider type.
const TOOLS = {
  claude_code: { backend: 'claude-code', name: 'Claude Code' },
  codex: { backend: 'codex', name: 'Codex' },
}

// Members with a running turn, by "chatId:agentId": the ones a message can be steered into.
const running = new Map()

/** Add a message from the user to the turn an external member is working on. */
async function steerMember({ chatId, agentId, messageId, text }) {
  const member = running.get(`${chatId}:${agentId}`)
  if (!member) return { success: false, error: 'This member is not working on a reply.' }
  if (!text?.trim()) return { success: false, error: 'The message is empty.' }
  try {
    const { outcome } = await member.runner.steer(text)
    if (outcome !== 'injected') {
      return { success: false, outcome, error: outcome === 'unsupported' ? 'This tool does not accept messages while it works.' : 'The reply had already finished.' }
    }
    member.steered({ role: 'user', content: text, _messageId: messageId })
    return { success: true, outcome }
  } catch (error) {
    return { success: false, error: error.message }
  }
}

/** Why an entry point that runs ClanKit's own loop cannot serve these agents, or null. */
function externalRefusal(agentIds, agents, config) {
  const found = agents.find(agent => agentIds.includes(agent.id) && isExternalAgent(agent, config))
  return found ? `${found.name} is driven by an external tool. Use it from the main chat view.` : null
}

function toolProvider(agent, config) {
  if (!agent?.providerId) return null
  const provider = (config?.providers || []).find(entry => entry.id === agent.providerId || entry.type === agent.providerId)
  return Object.hasOwn(TOOLS, provider?.type || '') ? provider : null
}

/** How to run an agent whose provider is an external tool; null for every other agent. */
function externalSettings(agent, config) {
  const provider = toolProvider(agent, config)
  if (!provider) return null
  return {
    backend: TOOLS[provider.type].backend,
    mode: provider.settings?.mode || null,
    model: agent.modelId || null,
    // The provider whose key and address the tool uses instead of its own sign-in.
    providerId: provider.settings?.sourceProviderId || null,
  }
}

const isExternalAgent = (agent, config) => !!toolProvider(agent, config)

// Replaced by tests, which run without the tools installed.
const deps = {
  createRunner: options => require('../agent/external').createExternalRunner(options),
}

/** Entry points without a chat window cannot show an external member's permission requests. */
function assertBuiltinRuntime(agent, config) {
  const provider = toolProvider(agent, config)
  if (!provider) return
  throw new Error(`Agent "${agent.name}" is driven by ${TOOLS[provider.type].name} and can only be used in a chat window.`)
}

const sha1 = text => crypto.createHash('sha1').update(text).digest('hex')

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

const authorOf = message => message.agentId || message._agentId || ''

// A reply built during the turn and the same reply reloaded by the window differ in shape and
// whitespace, so replies are identified by author and text.
function fingerprint(message) {
  if (message.role === 'user') return message._messageId || `u:${sha1(textOf(message.content))}`
  return sha1(authorOf(message) + textOf(message.content).replace(/\s+/g, ''))
}

function introduction({ agentId, agentName, roster, isGroup, language }) {
  const reply = `Reply in the language of the user. If their messages do not make it clear, use ${language === 'zh' ? 'Chinese' : 'English'}.`
  if (!isGroup) return `You are replying inside the ClanKit chat app. ${reply}`

  const members = (roster || [])
    .filter(member => member.id !== agentId)
    .map(member => `- @${member.name}${member.description ? `: ${member.description}` : ''}`)
  return [
    `You are "${agentName}" in a group chat in the ClanKit app, shared with the user and these members:`,
    ...members,
    'Messages from other members are prefixed with their name in brackets.',
    'A member only receives your reply as a request if you mention them as @Name. Mention them when you expect an answer, and do not mention anyone when you are done.',
    reply,
  ].join('\n')
}

function buildExternalInput({ messages, agentId, agentName, roster = [], delivered = [], isNewSession, isGroup, language }) {
  const seen = new Set(isNewSession ? [] : delivered)
  const nameOf = id => roster.find(member => member.id === id)?.name || 'Assistant'
  const parts = []
  const attachments = []

  for (const message of messages || []) {
    // Compaction summaries belong to the agent that requested them.
    if (message.compaction || (message.role !== 'user' && message.role !== 'assistant')) continue
    const own = message.role === 'assistant' && authorOf(message) === agentId
    const content = textOf(own ? message.content : (message._peerContent ?? message.content)).trim()
    if (!content) continue
    const id = fingerprint(message)
    if (seen.has(id)) continue
    seen.add(id)
    if (own && !isNewSession) continue

    if (message.role === 'user') {
      parts.push(isGroup || isNewSession ? `[User]: ${content}` : content)
      attachments.push(...(message.attachments || []))
    } else {
      const author = own ? agentName : nameOf(authorOf(message))
      // Group history may already carry the author prefix.
      parts.push(content.startsWith(`[${author}]:`) ? content : `[${author}]: ${content}`)
    }
  }

  const intro = isNewSession && parts.length ? [introduction({ agentId, agentName, roster, isGroup, language })] : []
  return {
    text: [...intro, ...parts].join('\n\n'),
    attachments,
    delivered: [...seen].slice(-MAX_DELIVERED),
  }
}

function failure(code, message) {
  return Object.assign(new Error(message), { code })
}

function workingFolder(chatMeta) {
  const folder = chatMeta.externalWorkingPath || chatMeta.chatWorkingPath
  if (!folder) throw failure('no_working_folder', 'Set a working folder for this chat before using this member.')
  let isDirectory = false
  try { isDirectory = fs.statSync(folder).isDirectory() } catch {}
  if (!isDirectory) throw failure('no_working_folder', `The working folder does not exist: ${folder}`)
  return folder
}

/** What the orchestrator asks of this member for this turn, beyond the conversation itself. */
function turnNotes(run) {
  const notes = []
  if (run.assignedTask) notes.push(`[Your assigned task for this turn: ${run.assignedTask}]`)
  if (run.guidance) notes.push(run.guidance)
  if (run.isGroup) {
    const others = run.roster.filter(member => member.id !== run.agentId).map(member => `@${member.name}`).join(' or ')
    notes.push(`[Write only your own reply. If you expect a member to answer or to check your work, end with ${others}. Otherwise mention nobody.]`)
  }
  return notes
}

const uniqueFiles = files => [...new Map(files.map(file => [file.id || file.path || file.name, file])).values()]

/**
 * Run one reply of an external member. The runner is registered like an agent loop, so stop and
 * permission answers reach it. `emit` sends a chunk to the chat window.
 */
async function runExternalMember({ run, chatId, chatMeta, config, dataDir, emit, registry, onSteered }) {
  const { agentId, agentName, external } = run
  const key = `${chatId}:${agentId}`
  const send = chunk => emit({ ...chunk, agentId, agentName })
  const cancelled = () => registry.isChatCancelled(chatId)
  let text = ''
  let noticeLength = 0
  let runner = null
  let member = null
  const onChunk = chunk => {
    if (chunk.type === 'text') text += chunk.text || ''
    send(chunk)
  }
  // A notice alone is not a reply.
  const result = (success, error) => ({
    agentId, agentName, success, ...(error ? { error } : {}), text: text.length > noticeLength ? text : '',
  })

  try {
    if (registry.consumePendingStop(chatId) || cancelled()) return result(false, 'Cancelled before start')
    const cwd = workingFolder(chatMeta)
    const store = createSessionStore(dataDir)
    const providerId = external.providerId || null
    const model = external.model || null
    const record = store.get(chatId, agentId)
    const reusable = !!record && record.backend === external.backend && record.cwd === cwd &&
      (record.providerId || null) === providerId && (record.model || null) === model

    runner = deps.createRunner({
      backend: external.backend, cwd, mode: external.mode || null, model, providerId,
      sessionId: reusable ? record.sessionId : null, config, onChunk,
    })
    // Messages steered in belong to what this member has been sent; other members see them later.
    const steered = []
    member = {
      runner,
      steered: message => {
        steered.push(fingerprint(message))
        onSteered?.(message)
      },
    }
    registry.registerLoop(key, runner, { chatId, agentId, agentName, isGroup: run.isGroup, external: true })
    running.set(key, member)

    const { sessionId, resumed } = await runner.open()
    if (cancelled()) return result(false, 'Cancelled')
    send({ type: 'steering_support', supported: !!runner.supportsSteering })
    if (record && !resumed) {
      onChunk({ type: 'text', text: '_The previous session could not be continued, so a new one was started with the chat history._\n\n' })
      noticeLength = text.length
    }

    const input = buildExternalInput({
      messages: run.messages, agentId, agentName, roster: run.roster, isGroup: run.isGroup,
      delivered: resumed ? record.delivered : [], isNewSession: !resumed, language: config?.language,
    })
    if (!input.text) return result(true)

    const { stopReason } = await runner.prompt(
      [input.text, ...turnNotes(run)].join('\n\n'),
      uniqueFiles([...input.attachments, ...(run.attachments || [])]),
    )
    store.set(chatId, agentId, {
      backend: external.backend, sessionId, cwd, providerId, model,
      delivered: [...input.delivered, ...steered].slice(-MAX_DELIVERED),
    })
    return stopReason === 'cancelled' ? result(false, 'Cancelled') : result(true)
  } catch (error) {
    if (cancelled()) return result(false, 'Cancelled')
    // Codex's default sandbox can fail to start and take the process with it. ClanKit does not widen
    // permissions by itself; it says where the user can.
    const hint = external.backend === 'codex' && error.code === 'adapter_crashed'
      ? ' If this repeats, the permission mode may not work on this computer: choose another in the Codex provider settings.'
      : ''
    send({ type: 'agent_error', errorCode: error.code || 'unknown', error: `${error.message}${hint}` })
    return result(false, error.message)
  } finally {
    // A turn stopped to make way for the next one can end after that one has registered.
    if (member && running.get(key) === member) {
      running.delete(key)
      registry.unregisterLoop(key)
    }
    await runner?.dispose().catch(() => {})
    send({ type: 'agent_end' })
  }
}

module.exports = { buildExternalInput, fingerprint, externalSettings, isExternalAgent, assertBuiltinRuntime, runExternalMember, steerMember, externalRefusal, deps }
