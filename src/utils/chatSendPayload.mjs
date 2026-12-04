// Pure builders for the agent send payload. Shared by the renderer and the
// headless eval driver, so this module must not import anything.

/** Put long pasted text back in place of its markers. */
export function resolveLongBlobs(text, blobs) {
  return Object.keys(blobs || {}).length ? text.replace(/\{\{BLOB:([a-z0-9-]+)\}\}/g, (_, id) => blobs[id] ?? '') : text
}

const TOOL_ERROR_RE = /Error|error|Traceback|ENOENT|not found|command not|fatal:|No such file|Invalid switch|ModuleNotFoundError|ImportError|No module named|exit.code[:\s]+[1-9]/i

// Later turns see a tool result only through this excerpt; errors and totals tend to be at the end.
const HEAD_CHARS = 600
const TAIL_CHARS = 200

function excerpt(text) {
  const omitted = text.length - HEAD_CHARS - TAIL_CHARS
  if (omitted <= 0) return text
  return `${text.slice(0, HEAD_CHARS)} [truncated: ${omitted} chars omitted] ${text.slice(-TAIL_CHARS)}`
}

const MAX_INPUT_CHARS = 500

const succeeded = text => !!text && !TOOL_ERROR_RE.test(text.slice(0, 300))

function shortInput(input) {
  if (!input || typeof input !== 'object') return String(input || '').slice(0, MAX_INPUT_CHARS)
  return Object.fromEntries(Object.entries(input).map(([key, value]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value) || ''
    return [key, text.length > MAX_INPUT_CHARS ? `${text.slice(0, MAX_INPUT_CHARS)} [truncated]` : value]
  }))
}

/**
 * Tool calls of an earlier reply as data. The main process turns them into provider tool records, so the
 * model can see them and learn from failures without finding them written in its own voice.
 */
function toToolCalls(toolSegs) {
  return toolSegs.map(s => {
    const output = String(s.output || '')
    return { name: s.name, input: shortInput(s.input), output: excerpt(output), ok: succeeded(output) }
  })
}

/**
 * Build a tool execution log string from tool segments.
 * Only other participants are shown it, as part of the quoted reply.
 * @param {Array} toolSegs - Array of {type:'tool', name, input, output} segments
 * @returns {string} Tool log text to append, or '' if no tool segments
 */
export function buildToolLog(toolSegs) {
  if (!toolSegs || toolSegs.length === 0) return ''
  const log = toolSegs.map((s, i) => {
    const outStr = String(s.output || '')
    const ok = succeeded(outStr)
    const inputSummary = typeof s.input === 'string' ? s.input.slice(0, 500) : JSON.stringify(s.input || {}).slice(0, 500)
    const outputSummary = excerpt(outStr)
    return `${i + 1}. ${ok ? '✓' : '✗'} ${s.name}(${inputSummary}) → ${outputSummary}`
  }).join('\n')
  return `\n\n[Tool execution log from this response:\n${log}\n]`
}

// Results of these belong to the agent that ran them: its skills, memory and knowledge bases.
const PRIVATE_TOOLS = new Set(['load_skill', 'read_skill_resource', 'read_memory', 'update_memory', 'search_chat_history', 'knowledge_manage', 'clankit_knowledge'])
const isPrivateTool = name => PRIVATE_TOOLS.has((name || '').replace(/^mcp__(?:clankit|clankit_tools)__/, '').replace(/^mcp\.(?:clankit|clankit_tools)\./, ''))

// A message can be nothing but a screenshot; the model and the history still need some text for it.
export const IMAGE_ONLY_TEXT = '[Image]'
const hasImage = m => !!m.attachments?.some(a => a.type === 'image')

/**
 * Project stored chat messages into the history sent to the main process.
 * Keeps _agentId/_userAgentId so the single-agent path can prefix messages
 * from previous agents.
 */
export function buildApiHistory(messages, { resolveBlobs = true } = {}) {
  const rejected = rejectedFileMessages(messages)
  return messages
    .filter(m => {
      if (m.role === 'user') return !!(m.content || hasImage(m))
      if (m.role === 'assistant' && !m.streaming) return !!(m.content || m.segments?.length)
      return false
    })
    .map(m => {
      let content = m.content || (m.role === 'user' && hasImage(m) ? IMAGE_ONLY_TEXT : '')
      // Resolve long-blob markers so the LLM sees the full content
      if (resolveBlobs && m.longBlobs && Object.keys(m.longBlobs).length > 0) {
        content = content.replace(/\{\{BLOB:([a-z0-9-]+)\}\}/g, (_, id) => m.longBlobs[id] ?? '')
      }
      const toolSegs = (m.segments || []).filter(s => s.type === 'tool' && !s._fromLog)
      const shared = toolSegs.filter(s => !isPrivateTool(s.name))
      // Other agents read the reply with the shareable part of its record; the author gets the calls as data.
      const tools = toolSegs.length ? { toolCalls: toToolCalls(toolSegs), _peerContent: content + buildToolLog(shared) } : {}
      return {
        role: m.role, content, ...tools,
        _agentId: m.agentId || null, _userAgentId: m.userAgentId || null,
        // External members are sent each user message once; the id tells them apart.
        ...(m.role === 'user' && m.id ? { _messageId: m.id } : {}),
        // Preserve manual-compaction checkpoint metadata so the backend can
        // slice from it (sliceFromLastCompaction). Without this the markers
        // arrive as plain {role,content} and compaction never reduces context.
        ...(m.compaction ? { compaction: true, _compactionAgentId: m._compactionAgentId ?? null } : {}),
        // Files travel with the message they were sent with, so later turns still see them.
        ...(m.role === 'user' && m.attachments?.length && !rejected.has(m) ? { attachments: m.attachments } : {}),
      }
    })
    .filter(m => !!(m.content || m.toolCalls))
}

// A provider turning down the file itself, as opposed to a network or server failure.
// Same rule as electron/agent/historyAttachments.js (this module must not import anything).
const REJECTED_FILE = /image|vision|multi-?modal|media.?type/i

/** User messages whose files the model refused: sending them again would fail every later turn. */
function rejectedFileMessages(messages) {
  const rejected = new Set()
  let asked = null
  for (const m of messages) {
    if (m.role === 'user') asked = m
    else if (asked && m.isError && REJECTED_FILE.test(m.errorDetail || m.content || '')) rejected.add(asked)
  }
  return rejected
}

/** What a stored user message keeps of its files: no raw bytes, but the preview and any text. */
export function buildAttachmentMeta(attachments) {
  return attachments.map(({ id, name, type, path, size, preview, mediaType, content }) => ({
    id, name, type, path, size, preview, mediaType, ...(type === 'text' ? { content } : {}),
  }))
}

/** History sent to agent:compact-standalone for one agent. */
export function buildCompactionHistory(messages, agentId) {
  return messages
    .filter(m => (m.role === 'user' && m.content) || (m.role === 'assistant' && !m.streaming && m.content))
    // Filter to this agent's relevant history: drop other agents' compaction pairs
    // so this compaction call doesn't re-summarize another agent's summary.
    .filter(m => !(m.compaction && m._compactionAgentId && m._compactionAgentId !== agentId))
    .map(m => ({ role: m.role, content: m.content }))
}

/** Messages stored after a successful manual compaction: a hidden summary pair and the visible banner. */
export function buildCompactionMessages({ agentId, agentName, assistantContent, tokensBefore, tokensAfter }) {
  const summary = typeof assistantContent === 'string' ? assistantContent.trim() : ''
  if (!summary || summary === '[Context compacted]') return []

  return [
    {
      role: 'user',
      content: '[Context compaction requested]',
      compaction: true,
      hidden: true,
      _compactionAgentId: agentId,
    },
    {
      role: 'assistant',
      content: summary,
      compaction: true,
      hidden: true,
      _compactionAgentId: agentId,
    },
    {
      role: 'system',
      compaction: true,
      compactionKind: 'manual',
      agentId,
      agentName,
      tokensBefore,
      tokensAfter,
      content: 'Context compacted',
      segments: [{ type: 'text', content: 'Context compacted' }],
      streaming: false,
    },
  ]
}

/** Chat-level metadata sent with every agent:send-message call. */
export function buildTargetChatMeta(chat, { isGroup, activeSystemAgentIds, aiDocEnabled, modelContextWindows, chatgptContextWindows }) {
  const copy = value => JSON.parse(JSON.stringify(value))
  return {
    permissionMode: chat.permissionMode || 'inherit',
    chatAllowList: copy(chat.chatAllowList || []),
    chatDangerOverrides: copy(chat.chatDangerOverrides || []),
    maxAgentRounds: chat.maxAgentRounds ?? 10,
    mode: chat.mode || 'chat',
    chatWorkingPath: (chat.mode === 'productivity' && chat.workingPath) ? chat.workingPath : null,
    aiDocEnabled,
    // External members work in the chat's folder whatever the chat mode.
    externalWorkingPath: chat.workingPath || null,
    modeTransitionPending: chat.modeTransitionPending ? copy(chat.modeTransitionPending) : null,
    agentOverrides: copy(chat.agentOverrides || {}),
    userAgentId: chat.userAgentId || null,
    systemAgentId: isGroup ? null : (activeSystemAgentIds[0] || chat.systemAgentId || null),
    groupAudienceMode: chat.groupAudienceMode || 'auto',
    groupAudienceAgentIds: copy(chat.groupAudienceAgentIds || []),
    modelContextWindows,
    chatgptContextWindows,
    chatTitle: chat.title || null,
    chatType: chat.type || 'chat',
    analysisTargetAgentId: chat.analysisTargetAgentId || null,
    effort: chat.effort || null,
  }
}
