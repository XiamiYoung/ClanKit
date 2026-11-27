// Pure builders for the agent send payload. Shared by the renderer and the
// headless eval driver, so this module must not import anything.

const TOOL_ERROR_RE = /Error|error|Traceback|ENOENT|not found|command not|fatal:|No such file|Invalid switch|ModuleNotFoundError|ImportError|No module named|exit.code[:\s]+[1-9]/i

/**
 * Build a tool execution log string from tool segments.
 * Appended to assistant message content so the LLM can see previous tool
 * interactions and learn from failures across turns.
 * @param {Array} toolSegs - Array of {type:'tool', name, input, output} segments
 * @returns {string} Tool log text to append, or '' if no tool segments
 */
export function buildToolLog(toolSegs) {
  if (!toolSegs || toolSegs.length === 0) return ''
  const log = toolSegs.map((s, i) => {
    const outStr = String(s.output || '')
    const ok = outStr && !TOOL_ERROR_RE.test(outStr.slice(0, 300))
    const inputSummary = typeof s.input === 'string' ? s.input.slice(0, 500) : JSON.stringify(s.input || {}).slice(0, 500)
    const outputSummary = outStr.slice(0, 200)
    return `${i + 1}. ${ok ? '✓' : '✗'} ${s.name}(${inputSummary}) → ${outputSummary}`
  }).join('\n')
  return `\n\n[Tool execution log from this response:\n${log}\n]`
}

/**
 * Project stored chat messages into the history sent to the main process.
 * Keeps _agentId/_userAgentId so the single-agent path can prefix messages
 * from previous agents.
 */
export function buildApiHistory(messages, { resolveBlobs = true } = {}) {
  return messages
    .filter(m => {
      if (m.role === 'user') return !!m.content
      if (m.role === 'assistant' && !m.streaming) return !!(m.content || m.segments?.length)
      return false
    })
    .map(m => {
      let content = m.content || ''
      // Resolve long-blob markers so the LLM sees the full content
      if (resolveBlobs && m.longBlobs && Object.keys(m.longBlobs).length > 0) {
        content = content.replace(/\{\{BLOB:([a-z0-9-]+)\}\}/g, (_, id) => m.longBlobs[id] ?? '')
      }
      // Inject tool execution log so the LLM can see previous tool interactions
      // and learn from failures across turns (avoid repeating the same mistakes).
      const toolSegs = (m.segments || []).filter(s => s.type === 'tool' && !s._fromLog)
      if (toolSegs.length > 0) {
        content += buildToolLog(toolSegs)
      }
      return {
        role: m.role, content,
        _agentId: m.agentId || null, _userAgentId: m.userAgentId || null,
        // Preserve manual-compaction checkpoint metadata so the backend can
        // slice from it (sliceFromLastCompaction). Without this the markers
        // arrive as plain {role,content} and compaction never reduces context.
        ...(m.compaction ? { compaction: true, _compactionAgentId: m._compactionAgentId ?? null } : {}),
      }
    })
    .filter(m => !!m.content)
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
    modeTransitionPending: chat.modeTransitionPending ? copy(chat.modeTransitionPending) : null,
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
