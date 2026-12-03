/**
 * IPC handlers for the Agent Loop — the core AI execution engine.
 * Channels: agent:*
 *
 * This is the largest and most complex IPC module. It manages:
 * - Agent execution (single + group/multi-agent mode)
 * - Streaming response chunks to renderer
 * - Tool execution permissions
 * - Context compaction
 * - Memory extraction (post-turn)
 * - Document editing (inline edit + full doc agent)
 * - Utility model calls (prompt enhancement, @mention resolution, task dispatch, title suggestion)
 * - Provider testing
 */
const path = require('path')
const fs = require('fs')
const { ipcMain } = require('electron')
const { v4: uuidv4 } = require('uuid')
const { logger } = require('../logger')
const ds = require('../lib/dataStore')
const winRef = require('../lib/windowRef')
const memHelpers = require('../lib/memoryHelpers')
const { AgentLoop } = require('../agent/agentLoop')
const { sliceFromLastCompaction } = require('../agent/messageConverter')
const { recentUserTexts } = require('../agent/replyLanguage')
const { mcpManager } = require('../agent/mcp/McpManager')
const { MemoryExtractor } = require('../agent/core/MemoryExtractor')

const { HistoryIndex } = require('../memory/HistoryIndex')
const { accumulateUsage } = require('./store')
const { externalSettings, isExternalAgent, assertBuiltinRuntime, runExternalMember, runExternalCompact, steerMember, externalRefusal } = require('./externalTurn')
const { isTaskProvider } = require('../agent/modelTasks/textTask')
const { utilityUsage } = require('../agent/core/utilityUsage')
const { buildExtractionInput } = require('../agent/core/memoryWindow')
const { getInstance: getChatStore } = require('../chat/ChatStore')
const { queryRAG } = require('./knowledge')
const { createChunkAccumulator } = require('../agent/chunkAccumulator')
const { normalizeAgents, normalizeTools, normalizeMcpServers } = require('../agent/dataNormalizers')
const notifier = require('../lib/notifier')

/**
 * Fire-and-forget completion notification. Finds the last assistant message in
 * trackMessages, looks up its agent name, and sends a system notification. The
 * notifier already suppresses when the user is looking at the same chat.
 */
function _fireChatCompletionNotification(chatId, trackMessages, agentsById, fullCfg) {
  try {
    if (!Array.isArray(trackMessages) || trackMessages.length === 0) return
    let last = null
    for (let i = trackMessages.length - 1; i >= 0; i--) {
      const m = trackMessages[i]
      if (m?.role === 'assistant' && m?.agentId) { last = m; break }
    }
    if (!last) return
    const agent = agentsById?.[last.agentId]
    const agentName = agent?.name || 'Agent'
    const finalText = typeof last.content === 'string' ? last.content : ''
    // Fire-and-forget — never block the send_message_complete return path.
    notifier.notifyChatComplete({ chatId, agentName, finalText, config: fullCfg })
      .catch(err => logger.warn('[notifier] notifyChatComplete rejected:', err.message))
  } catch (err) {
    logger.warn('[notifier] _fireChatCompletionNotification error:', err.message)
  }
}
const {
  detectModelProviderType: _detectModelProviderType,
  isProviderActive: _isProviderActive,
  applyProviderCredsToConfig: _applyProviderCredsToConfig,
  normalizeLoopConfig: _normalizeLoopConfig,
  validateLoopConfig: _validateLoopConfig,
  buildHeuristicSequentialDispatch: _buildHeuristicSequentialDispatch,
  injectCachedModelMaxOutputTokens: _injectCachedModelMaxOutputTokensShared,
} = require('./agentRuntimeUtils')
const { withIsolatedAgentLoop } = require('../agent/runIsolatedAgentLoop')


// Inject API-cached max_output_tokens from provider-models.json into loopConfig
function _injectCachedModelMaxOutputTokens(loopConfig) {
  _injectCachedModelMaxOutputTokensShared(loopConfig, ds)
}

// --- IPC: Agent Loop ---------------------------------------------------------
// is resolved. im-bridge modules use lazy getDataDir() so they pick it up.
const activeLoops = new Map()          // chatId -> AgentLoop
const activeLoopMeta = new Map()       // same key as activeLoops → { chatId, agentId, agentName, isGroup }
const pendingStops = new Set()         // chatIds where stop was requested before loop existed
const lastContextSnapshots = new Map() // chatId -> snapshot
const chatLoadedSkills = new Map()     // chatId -> Map(agentId -> Map(skillId -> content))
// External members take part in ClanKit memory unless their access is off.
const _usesMemory = run => (!run.external || !!run.externalMemory) && !Object.prototype.hasOwnProperty.call(run.agentPrompts || {}, 'memoryOverride')

/** Facts waiting for the user's confirmation, as an instruction for one reply; they are asked once. */
function _takePendingMemory(chatId) {
  const pending = pendingMemoryFacts.get(chatId)
  if (!pending?.length) return null
  pendingMemoryFacts.delete(chatId)
  return [
    '[MEMORY PENDING CONFIRMATION]',
    'The following facts were observed but need user confirmation.',
    'At an appropriate moment, naturally ask the user if they want you to remember them.',
    'If confirmed, call update_memory. Do not be abrupt — integrate naturally.',
    ...pending.map(p => `- [${p.section}] ${p.entry} (for ${p.target})`),
    '[/MEMORY PENDING CONFIRMATION]',
  ].join('\n')
}

const lastExtractedMsgCount = new Map() // chatId -> message count at last extraction
const pendingMemoryFacts = new Map()    // chatId -> Array of pending fact objects (medium-confidence)
// Live chat permission state — Map(chatId → { chatMode, chatAllowList }). Refreshed
// at every agent:send-message IIFE entry from targetChatMeta AND mutated by
// agent:update-permission-mode. New AgentLoops created mid-turn (collab rounds,
// sequential-dispatch's later agents) read from here instead of the stale
// closure-captured targetChatMeta, so a live mode flip propagates to them too.
const liveChatPermissionState = new Map()
function _setLivePermState(chatId, chatMode, chatAllowList) {
  liveChatPermissionState.set(chatId, {
    chatMode: chatMode || 'inherit',
    chatAllowList: Array.isArray(chatAllowList) ? chatAllowList : [],
  })
}
function _getLivePermState(chatId, fallback) {
  return liveChatPermissionState.get(chatId) || fallback
}

// ── Loop registry API for non-IPC AgentLoop entry points (IM bridge, future
// task scheduler, etc). Iron-law three-piece: register before run, unregister
// in finally, consume pending stop before run. Without this, the agent:stop
// IPC can't reach the loop and chat.isRunning stays out of sync.
function registerLoop(key, loop, meta) {
  activeLoops.set(key, loop)
  activeLoopMeta.set(key, meta || {})
}
function unregisterLoop(key) {
  activeLoops.delete(key)
  activeLoopMeta.delete(key)
}
function consumePendingStop(chatId) {
  if (pendingStops.has(chatId)) {
    pendingStops.delete(chatId)
    return true
  }
  return false
}

// ── Per-chat cancellation flag for sequential per-agent fan-out (IM bridge's
// for-loop over respondingIds). One Esc must break the whole loop, not just
// kill the current agent and let the next one start. agent:stop sets this on
// every call; routeMessage clears it on entry and checks it before each loop.
const cancelledChats = new Set()
function markChatCancelled(chatId) {
  cancelledChats.add(chatId)
  // Auto-clear so a stale cancellation can't sabotage a much later send.
  setTimeout(() => cancelledChats.delete(chatId), 30000)
}
function isChatCancelled(chatId) {
  return cancelledChats.has(chatId)
}
function clearChatCancelled(chatId) {
  cancelledChats.delete(chatId)
}

/**
 * Build synthetic skill-injection message pair from a Map of loaded skills.
 * Returns an array of two messages (user + assistant) if skills exist, empty array otherwise.
 */
function _buildSkillInjectionMessages(loadedSkills) {
  if (!loadedSkills || loadedSkills.size === 0) return []
  const skillEntries = []
  for (const [id, content] of loadedSkills) {
    skillEntries.push(`[SKILL: ${id}]\n${content}`)
  }
  return [
    { role: 'user', content: skillEntries.join('\n\n---\n\n') },
    { role: 'assistant', content: 'Skills loaded. I will follow these instructions.' },
  ]
}

/**
 * Prepend skill-injection messages to each agentRun's messages array.
 * Mutates the runs in-place.
 */
function _injectSkillsIntoRuns(agentRuns, loadedSkills) {
  for (const run of agentRuns) {
    const agentSkills = loadedSkills?.get(run.agentId)
    const allowedIds = new Set((run.enabledSkills || []).map(skill => skill.id))
    const allowedSkills = new Map([...((agentSkills instanceof Map) ? agentSkills : [])]
      .filter(([id]) => allowedIds.has(id)))
    const skillMessages = _buildSkillInjectionMessages(allowedSkills)
    if (run.messages) {
      run.messages = [...skillMessages, ...run.messages]
    }
  }
}

const _memoryStoreMod = require('../memory/memoryStore')

/** Read agent memory as markdown via the SQLite-backed MemoryStore. Returns null when missing. */
function readMemoryFileSync(agentId, agentType) {
  if (!agentId) return null
  try {
    const store = _memoryStoreMod.getInstance(ds.paths().MEMORY_DIR)
    return store.readMarkdown(agentId, agentType)
  } catch (err) {
    logger.error('readMemoryFileSync error', err.message)
    return null
  }
}

/**
 * Run post-turn memory extraction using the configured utility model.
 * Non-fatal -- failures are logged and silently ignored.
 *
 * High-confidence (≥0.8): auto-saved directly to memory store.
 * Medium-confidence (0.5–0.8): stored as pending facts for conversational confirmation.
 * Low-confidence (<0.5): discarded (filtered out in MemoryExtractor).
 */
async function runMemoryExtraction(event, chatId, messages, config, agentPrompts, participants, sinceCount = 0) {
  try {
    // Use the globally configured utility model — supports all providers.
    const um = config.utilityModel
    if (!um?.provider || !um?.model) {
      logger.debug('[Memory] skip: utility model not configured', { chatId })
      return
    }
    const providerCfg = (config.providers || []).find(p => p.id === um.provider) || (config.providers || []).find(p => p.type === um.provider && p.apiKey)
    const providerType = providerCfg?.type || um.provider
    const externalTask = isTaskProvider({ type: providerType })
    if (!externalTask && !providerCfg?.apiKey) {
      logger.debug('[Memory] skip: provider missing apiKey', { chatId, provider: um.provider })
      return
    }
    if (!externalTask && !providerCfg?.baseURL && providerType !== 'google') {
      logger.debug('[Memory] skip: provider missing baseURL', { chatId, provider: um.provider })
      return
    }

    logger.debug('[Memory] start', { chatId, provider: um.provider, model: um.model, msgCount: messages?.length })

    const isOpenAI = providerType !== 'anthropic' && providerType !== 'openrouter' && providerType !== 'google'
    const extractor = new MemoryExtractor({
      model:        um.model,
      apiKey:       providerCfg.apiKey,
      baseURL:      providerCfg.baseURL,
      isOpenAI,
      directAuth:   isOpenAI && providerType !== 'openai',
      providerType,
      textCaller:   externalTask ? _organizingCaller(config, chatId) : null,
    })

    const { user: userText, assistant: assistantText } = buildExtractionInput(messages, sinceCount)
    if (!userText || !assistantText) {
      logger.debug('[Memory] skip: no user+assistant text', { chatId })
      return
    }

    let userAgentId = agentPrompts?.userAgentId || null
    // Resolve default user agent when chat has no explicit user agent
    if (!userAgentId || userAgentId === '__default_user__') {
      try {
        const allAgents = normalizeAgents(ds.readAgentsCompat())
        const defaultUsr = (allAgents || []).find(a => a.type === 'user' && a.isDefault)
        userAgentId = defaultUsr?.id || '__default_user__'
      } catch (_) { userAgentId = '__default_user__' }
    }
    const systemAgentId = agentPrompts?.systemAgentId || '__default_system__'

    logger.debug('[Memory] agentIds', { chatId, userAgentId, systemAgentId })

    const userMemoryContent = readMemoryFileSync(userAgentId, 'users')
    const systemMemoryContent = readMemoryFileSync(systemAgentId, 'system')

    const suggestions = await extractor.extract({
      lastUserMessage: userText,
      lastAssistantMessage: assistantText,
      userMemoryContent,
      systemMemoryContent,
      userAgentId,
      systemAgentId,
      participants: participants || null,
      language: config.language || 'en',
    })

    logger.debug('[Memory] suggestions', { chatId, count: suggestions.length })

    if (suggestions.length === 0) return

    logger.agent('Memory extraction', { chatId, count: suggestions.length, model: um.model, provider: um.provider })

    const autoSave = suggestions.filter(s => s.confidence >= 0.8)
    const pending  = suggestions.filter(s => s.confidence >= 0.5 && s.confidence < 0.8)

    logger.debug('[Memory] confidence split', { chatId, autoSave: autoSave.length, pending: pending.length })

    // Auto-save high-confidence facts directly to memory store
    if (autoSave.length > 0) {
      const { MemoryUpdateTool } = require('../agent/tools/MemoryTool')
      const memoryTool = new MemoryUpdateTool()
      for (const item of autoSave) {
        logger.debug('[Memory] writing', { agentId: item.agentId, agentType: item.agentType, section: item.section, entry: item.entry?.slice(0, 80) })
        await memoryTool.execute('memory-auto', {
          agent_id: item.agentId,
          agent_type: item.agentType,
          section: item.section,
          action: 'add',
          entry: item.entry,
        }).catch(err => logger.warn('Memory auto-save failed', { entry: item.entry, error: err.message }))
      }
      logger.agent('Memory auto-saved', { chatId, count: autoSave.length })

      // Also write to new memory files (USER.md / MEMORY.md)
      const userAgentIdForMemory = userAgentId
      for (const item of autoSave) {
        memHelpers.appendMemoryEntry(
          item.agentId,
          userAgentIdForMemory,
          item.target,
          item.section,
          item.entry
        )
      }
    }

    // Store medium-confidence facts for conversational AI confirmation
    if (pending.length > 0) {
      const existing = pendingMemoryFacts.get(chatId) || []
      pendingMemoryFacts.set(chatId, [...existing, ...pending])
      logger.agent('Memory pending confirmation', { chatId, count: pending.length })
    }
  } catch (err) {
    logger.error('Memory extraction failed (non-fatal)', { chatId, error: err.message })
  }
}

async function _runStartupIndexRecovery() {
  try {
    const chatStore = getChatStore(ds.paths().DATA_DIR)
    const chatsIndex = chatStore.listChatIndex()
    if (!Array.isArray(chatsIndex)) return

    logger.debug('[Startup] checking for unindexed chats', { total: chatsIndex.length })

    for (const meta of chatsIndex) {
      const agentIds = require('../memory/historyAgentIds').historyAgentIds(meta)
      const chatIndexer = new HistoryIndex(ds.paths().AGENT_MEMORY_DIR)
      const missing = agentIds.filter(id => !chatIndexer.getIndexedChatIds(id).has(meta.id))
      if (!missing.length) continue

      // Yield to event loop between each chat to stay non-blocking
      await new Promise(resolve => setImmediate(resolve))

      try {
        const messages = chatStore.getMessages(meta.id)
        if (messages && messages.length > 0) {
          for (const agentId of missing) chatIndexer.indexChat(meta.id, messages, agentId)
        }
      } catch (err) {
        logger.error('[Startup] failed to index chat', { chatId: meta.id, error: err.message })
      }
    }

    logger.debug('[Startup] index recovery complete')
  } catch (err) {
    logger.error('[Startup] index recovery failed (non-fatal)', err.message)
  }
}

// ── Error classification ───────────────────────────────────────────────────────

function _classifyError(err) {
  const msg = (err.message || '').toLowerCase()
  const status = err.status || err.statusCode || 0
  if (msg.includes('maximum context length') || msg.includes('context_length_exceeded')) return 'context_overflow'
  if (msg.includes('max_tokens') || msg.includes('max_completion_tokens')) return 'max_tokens_invalid'
  if (msg.includes('rate limit') || status === 429) return 'rate_limited'
  if (msg.includes('authentication') || msg.includes('unauthorized') || msg.includes('invalid.*api.key') || status === 401 || status === 403) return 'auth_error'
  if (msg.includes('timeout') || msg.includes('econnrefused') || msg.includes('econnreset') || msg.includes('enotfound') || msg.includes('fetch failed')) return 'connection_error'
  if (msg.includes('tool use') || msg.includes('tool_use')) return 'tool_not_supported'
  if (msg.includes('content filter') || msg.includes('content_policy')) return 'content_filtered'
  if (status === 400) return 'bad_request'
  if (status >= 500) return 'server_error'
  return 'unknown'
}

// ── Provider credential helpers (mirrors useAgentCollaboration.js) ─────────────

function _filterByRequired(items, requiredIds) {
  if (!requiredIds || requiredIds.length === 0) return []
  return (items || []).filter(item => requiredIds.includes(item.id))
}

// What a run is confined to when the saved config says nothing about the sandbox.
const defaultSandbox = () => ({ defaultMode: 'sandbox', sandboxAllowList: [] })

// Skills that ship with every agent regardless of agent.requiredSkillIds.
// These are docs/prompt-only skills that teach the LLM how to use always-on
// core tools (manage_agents / manage_tasks etc). Adding the SKILL.md content
// to the system prompt lets the LLM execute the right workflow on the first
// try instead of trial-and-erroring through tool validation.
const ALWAYS_ON_SKILL_IDS = ['clankit-config-admin']

// Cache disk-loaded skill objects so repeated agent runs don't hit fs every time.
// Keyed by skillId; cleared if mtime advances (handles ensureBuiltinSkills upgrades).
const _alwaysOnSkillCache = new Map()  // id → { mtimeMs, skill }

/**
 * Load an always-on skill from `<DATA_DIR>/skills/<id>/{SKILL.md,manifest.json}`
 * and return a {id, name, description, systemPrompt} object suitable for the
 * agentLoop's enabledSkills array. Returns null if the skill folder is missing.
 */
function _loadAlwaysOnSkillFromDisk(dataPath, skillId) {
  if (!dataPath || !skillId) return null
  const path = require('path')
  const fs = require('fs')
  const skillDir = path.join(dataPath, 'skills', skillId)
  const skillFile = path.join(skillDir, 'SKILL.md')
  if (!fs.existsSync(skillFile)) return null
  try {
    const stat = fs.statSync(skillFile)
    const cached = _alwaysOnSkillCache.get(skillId)
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.skill
    const content = fs.readFileSync(skillFile, 'utf8')
    // Parse minimal frontmatter for name/description; fall back to id if absent.
    let name = skillId
    let description = ''
    const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---/m)
    if (fmMatch) {
      const fm = fmMatch[1]
      const nameLine = fm.match(/^name:\s*(.+)$/m)
      const descLine = fm.match(/^description:\s*(.+)$/m)
      if (nameLine) name = nameLine[1].trim()
      if (descLine) description = descLine[1].trim()
    }
    const skill = { id: skillId, name, description, systemPrompt: content }
    _alwaysOnSkillCache.set(skillId, { mtimeMs: stat.mtimeMs, skill })
    return skill
  } catch (err) {
    logger.warn('[alwaysOnSkill] failed to load', skillId, err.message)
    return null
  }
}

/**
 * Force-include the always-on skills in this agent's skill list. If the
 * renderer's enabledSkills array already contains them, reuse those objects
 * (which carry the latest SKILL.md content). Otherwise, load from disk.
 */
function _injectAlwaysOnSkills(agentSkills, enabledSkills, dataPath) {
  const presentIds = new Set((agentSkills || []).map(s => s?.id).filter(Boolean))
  const result = [...(agentSkills || [])]
  for (const id of ALWAYS_ON_SKILL_IDS) {
    if (presentIds.has(id)) continue
    const fromRenderer = (enabledSkills || []).find(s => s?.id === id && s.systemPrompt)
    if (fromRenderer) {
      result.push(fromRenderer)
      continue
    }
    const fromDisk = _loadAlwaysOnSkillFromDisk(dataPath, id)
    if (fromDisk) result.push(fromDisk)
  }
  return result
}

/**
 * Build the per-agent knowledge config for RAG injection.
 *
 * Auto-RAG fires whenever the agent has at least one KB in
 * `requiredKnowledgeBaseIds`. There is no longer a global on/off switch —
 * assignment is the gate. Built-in default Clank gets all KBs by convention.
 */
function _buildAgentKnowledgeConfig(agent, knowledgeCfg, hasChatOverride = false) {
  const requiredIds = agent?.requiredKnowledgeBaseIds ?? []
  const includeAll = !hasChatOverride && agent?.id === '__default_system__' && agent?.isBuiltin
  const kbConfigs = knowledgeCfg.knowledgeBases || {}
  const enabledKbs = {}
  for (const [kbId, cfg] of Object.entries(kbConfigs)) {
    if ((includeAll || requiredIds.includes(kbId)) && cfg.enabled !== false) enabledKbs[kbId] = { ...cfg }
  }
  if (Object.keys(enabledKbs).length === 0) return null
  return { knowledgeBases: enabledKbs }
}

function _inferAnthropicModel(cfg) {
  const a = cfg.anthropic || {}
  if (a.activeModel === 'opus')  return a.opusModel  || 'claude-opus-4-6'
  if (a.activeModel === 'haiku') return a.haikuModel || 'claude-haiku-4-5'
  return a.sonnetModel || 'claude-sonnet-4-5'
}

function _fallbackContextWindow(modelId, providerType) {
  if (!modelId) return null
  const m = modelId.toLowerCase()
  if (m.includes('claude') || providerType === 'anthropic') {
    if (m.includes('haiku')) return 200000
    return 1000000
  }
  return null
}

// ── Context-assembly runtime deps (attached to loopConfig, NOT agentCfg) ──
// agentCfg is JSON-cloned in _buildAgentRuns, which strips functions and
// method-bearing objects. These must be attached to the live loopConfig at
// each dispatch site instead.

// One-shot utility-model text caller for self-built summarization. Mirrors the
// agent:enhance-prompt resolution. Returns async ({ system, prompt }) => string.
function _buildUtilityModelCaller(config, chatId) {
  // Summaries cost tokens too, so they count toward the chat that asked for them.
  const record = response => { accumulateUsage(chatId, utilityUsage(response)).catch(() => {}) }
  return async ({ system, prompt, timeoutMs, requireComplete = false }) => {
    let um = (config.utilityModel?.provider && config.utilityModel?.model) ? config.utilityModel : null
    if (!um) {
      const active = (config.providers || []).filter(p => p.apiKey)
      const fb = active.find(p => p.type === 'google' || p.baseURL) || active[0]
      if (!fb) throw new Error('no utility model available')
      const map = { anthropic: 'claude-haiku-4-5-20251001', openrouter: 'openai/gpt-4o-mini', openai_official: 'gpt-4o-mini', deepseek: 'deepseek-chat', google: 'gemini-2.0-flash' }
      um = { provider: fb.type, model: fb.type === 'openai_chatgpt' ? fb.model : (fb.selectedModel || map[fb.type] || fb.type), _fallbackProviderCfg: fb }
    }
    const providers = config.providers || []
    const pc = um._fallbackProviderCfg || providers.find(p => p.id === um.provider) || providers.find(p => p.type === um.provider && p.apiKey)
    if (isTaskProvider(pc)) {
      const ordered = [pc, ...providers.filter(p => p !== pc)]
      return require('../agent/modelTasks/textTask').runExternalTextTask({ system, prompt, model: um.model, timeoutMs, config: { ...config, providers: ordered } })
    }
    if (!pc?.apiKey) throw new Error(`utility provider ${um.provider} missing apiKey`)
    const providerType = pc.type || um.provider
    const maxTokens = Math.min(config.maxOutputTokens || 2048, 2048)

    if (providerType === 'google') {
      const { GoogleGenAI } = require('@google/genai')
      const gc = new GoogleGenAI({ apiKey: pc.apiKey })
      const resp = await gc.models.generateContent({ model: um.model, contents: `${system}\n\n${prompt}` })
      record(resp)
      if (requireComplete && resp.candidates?.[0]?.finishReason !== 'STOP') throw new Error('The utility model did not finish the summary')
      return resp.candidates?.[0]?.content?.parts?.[0]?.text || ''
    }
    const isOpenAI = providerType !== 'anthropic' && providerType !== 'openrouter'
    if (isOpenAI) {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const oai = new OpenAIClient({
        openaiApiKey: pc.apiKey, openaiBaseURL: pc.baseURL.replace(/\/+$/, ''), customModel: um.model,
        _resolvedProvider: 'openai', defaultProvider: 'openai', _scenario: 'context-summary',
        ...(providerType !== 'openai' ? { _directAuth: true } : {}), provider: { type: providerType },
      })
      const r = await oai.getClient().chat.completions.create({
        model: um.model, ...oai.tokenLimit(maxTokens),
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      })
      record(r)
      if (requireComplete && r.choices?.[0]?.finish_reason !== 'stop') throw new Error('The utility model did not finish the summary')
      return r.choices?.[0]?.message?.content || ''
    }
    const { AnthropicClient } = require('../agent/core/AnthropicClient')
    const client = new AnthropicClient({ apiKey: pc.apiKey, baseURL: pc.baseURL.replace(/\/+$/, ''), customModel: um.model, _scenario: 'context-summary' }).getClient()
    const r = await client.messages.create({ model: um.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] })
    record(r)
    if (requireComplete && r.stop_reason !== 'end_turn') throw new Error('The utility model did not finish the summary')
    return r.content.filter(b => b.type === 'text').map(b => b.text).join('')
  }
}

// Memory work reads a lot and nobody waits on it, so an external tool gets plenty of time.
const ORGANIZE_TIMEOUT_MS = 10 * 60 * 1000
function _organizingCaller(config, chatId) {
  const call = _buildUtilityModelCaller(config, chatId)
  return request => call({ ...request, timeoutMs: ORGANIZE_TIMEOUT_MS })
}

// Persist a learned context window into config.providers[].modelSettings[modelId].
// Fresh read-modify-write to minimize the race window; dataStore handles
// credential encryption transparently. Best-effort — failures are logged only.
function _buildPersistLearnedWindow(providerType) {
  return (modelId, ceiling) => {
    try {
      const cfg = ds.readJSON(ds.paths().CONFIG_FILE)
      const entry = (cfg.providers || []).find(p => p.type === providerType)
      if (!entry) return
      entry.modelSettings = entry.modelSettings || {}
      entry.modelSettings[modelId] = { ...(entry.modelSettings[modelId] || {}), contextWindow: ceiling }
      ds.writeJSON(ds.paths().CONFIG_FILE, cfg)
      logger.info('[context] learned window persisted', JSON.stringify({ providerType, modelId, ceiling }))
    } catch (err) {
      logger.warn('[context] failed to persist learned window:', err.message)
    }
  }
}

// Attach context-assembly deps to a finalized loopConfig (post JSON-clone).
function _attachContextDeps(loopConfig, fullConfig) {
  try {
    loopConfig.chatStore = getChatStore(ds.paths().DATA_DIR)
    loopConfig.utilityModelCaller = _buildUtilityModelCaller(fullConfig, loopConfig.chatId)
    const pType = loopConfig.provider?.type || loopConfig._resolvedProvider
      || loopConfig.defaultProvider || fullConfig.defaultProvider
    loopConfig.persistLearnedWindow = _buildPersistLearnedWindow(pType)
  } catch (err) {
    logger.warn('[context] failed to attach context deps:', err.message)
  }
}

function _buildUserAgentPrompt(usrAgent) {
  if (!usrAgent) return null
  const parts = []
  if (usrAgent.name) parts.push(`User: ${usrAgent.name}${usrAgent.description ? ` — ${usrAgent.description}` : ''}.`)
  if (usrAgent.prompt) parts.push(usrAgent.prompt)
  return parts.length > 0 ? parts.join('\n\n') : null
}

/** The owner's persona in this chat. */
function _userPersona(agents = [], chatMeta = {}) {
  return chatMeta.userAgentId
    ? agents.find(agent => agent.id === chatMeta.userAgentId) || null
    : agents.find(agent => agent.type === 'user' && agent.isDefault) || null
}

/** Whose memory an external member uses, and the profile of the person it talks with. */
function _externalPrompts(agentId, agents, chatMeta) {
  const user = chatMeta.externalUserId ? null : _userPersona(agents, chatMeta)
  return {
    systemAgentId: agentId,
    userAgentId: chatMeta.externalUserId || user?.id || '__default_user__',
    userAgentName: user?.name || null,
    userAgentDescription: user?.description || null,
    userIdentityCard: user?.identityCard || null,
  }
}

/** Everything one agent is given for a turn: prompts, capabilities and its view of the history. */
function _buildAgentContext(agent, groupIds, rawMessages, targetChatMeta, allData) {
  const { agents, mcpServers, tools, knowledgeCfg, enabledSkills } = allData
  const agentsById = Object.fromEntries((agents || []).map(a => [a.id, a]))
  const pid = agent.id

  // A sender from outside the app is not the owner: none of the owner's profile goes along.
  const externalUserId = targetChatMeta.externalUserId || null
  const usrAgent = externalUserId ? null : _userPersona(agents, targetChatMeta)
  const userAgentPrompt = externalUserId ? '' : _buildUserAgentPrompt(usrAgent)

  const otherParticipants = (groupIds || [])
    .filter(id => id !== pid)
    .map(id => {
      const p = agentsById[id]
      return { id, name: p?.name || 'Unknown', description: p?.description || '', prompt: p?.prompt || '' }
    })

  // Handover note for user-agent switches
  const prevUsrIds = new Set()
  const curUsrId = usrAgent?.id || null
  for (const m of (externalUserId ? [] : rawMessages)) {
    const mid = m.userAgentId || m._userAgentId || null
    if (m.role === 'user' && mid && mid !== curUsrId) prevUsrIds.add(mid)
  }
  let handoverNote = null
  if (prevUsrIds.size > 0) {
    const notes = []
    for (const id of prevUsrIds) {
      const a = agentsById[id]
      if (a) notes.push(`Previous user "${a.name}" (messages prefixed with [${a.name}]:) is no longer in this conversation.`)
    }
    if (notes.length > 0) handoverNote = notes.join(' ')
  }

  // Analysis chat: resolve target agent for search_chat_history override
  const analysisTargetId = targetChatMeta.chatType === 'analysis' ? (targetChatMeta.analysisTargetAgentId || null) : null
  const analysisTargetAgent = analysisTargetId ? agentsById[analysisTargetId] : null

  const agentPrompts = {
    systemAgentPrompt: agent.prompt || '',
    userAgentPrompt:   userAgentPrompt || '',
    systemAgentId:     pid,
    userAgentId:       externalUserId || usrAgent?.id || '__default_user__',
    userAgentName:        usrAgent?.name || null,
    userAgentDescription: usrAgent?.description || null,
    // Identity card replaces verbatim user-prompt injection — see
    // systemPromptBuilder ABOUT THE USER block. May be null when the
    // user persona predates the card system or generation failed; the
    // builder falls back to name + description in that case.
    userIdentityCard:     usrAgent?.identityCard || null,
    groupChatContext: { agentName: agent.name, agentDescription: agent.description || '', otherParticipants },
    ...(handoverNote ? { chatHandoverNote: handoverNote } : {}),
    // Analysis chat context
    ...(analysisTargetId ? {
      analysisTargetAgentId:     analysisTargetId,
      analysisTargetAgentName:   analysisTargetAgent?.name || 'Unknown',
      analysisTargetAgentPrompt: analysisTargetAgent?.prompt || '',
      analysisTargetAgentType:   analysisTargetAgent?.type || 'system',
    } : {}),
  }

  const agentSkills    = _injectAlwaysOnSkills(
    _filterByRequired(enabledSkills,  agent.requiredSkillIds      ?? []),
    enabledSkills,
    ds.paths().DATA_DIR
  )
  const agentMcp       = _filterByRequired(mcpServers,     agent.requiredMcpServerIds  ?? [])
  const agentTools     = _filterByRequired(tools,          agent.requiredToolIds        ?? [])
  const hasKnowledgeOverride = Object.prototype.hasOwnProperty.call(targetChatMeta.agentOverrides?.[pid] || {}, 'requiredKnowledgeBaseIds')
  const agentKnowledge = _buildAgentKnowledgeConfig(agent, knowledgeCfg || {}, hasKnowledgeOverride)
  if (agentKnowledge) agentPrompts.hasKnowledge = true

  // Per-agent conversation view: other agents' messages prefixed with [Name]:
  const otherNamesList = otherParticipants.map(p => p.name).join(', ')
  const currentUsrId   = usrAgent?.id || null
  // Manual-compaction checkpoint: if this agent compacted, drop pre-checkpoint
  // history and keep only [summary + recent turns] (Claude Code / Codex style).
  const agentMessages  = sliceFromLastCompaction(rawMessages, pid)
    .filter(m => (m.role === 'user' && m.content) || (m.role === 'assistant' && !m.streaming && (m.content || m.toolCalls)))
    // Per-agent standalone compaction inserts hidden summary pairs tagged with
    // `_compactionAgentId`. Each agent must only see its own summary — drop pairs
    // belonging to other group agents so they don't pollute this agent's context.
    .filter(m => !(m.compaction && m._compactionAgentId && m._compactionAgentId !== pid))
    .map(m => {
      const msgAgentId = m.agentId || m._agentId || null
      const msgUsrId   = m.userAgentId || m._userAgentId || null
      if (m.role === 'assistant' && msgAgentId && msgAgentId !== pid) {
        const other = agentsById[msgAgentId]
        return { role: 'assistant', content: `[${other?.name || 'Agent'}]: ${_peerView(m)}` }
      }
      if (m.role === 'user' && msgUsrId && msgUsrId !== currentUsrId) {
        const prev = agentsById[msgUsrId]
        return { role: 'user', content: `[${prev?.name || 'Previous User'}]: ${m.content}`, ..._files(m) }
      }
      return { role: m.role, content: m.content, ..._own(m) }
    })

  // Structural safeguard: append one-turn constraint to last user message (group only)
  if ((groupIds || []).length > 1 && agentMessages.length > 0) {
    const lastIdx = agentMessages.length - 1
    if (agentMessages[lastIdx].role === 'user') {
      agentMessages[lastIdx] = {
        ...agentMessages[lastIdx],
        content: agentMessages[lastIdx].content + `\n\n[SYSTEM: ${agent.name}, write ONLY your own single response. Do NOT write lines, dialogue, quoted transcript, or speaker labels for ${otherNamesList}. Do NOT output text like [Name]: ... for anyone else. Do NOT continue, summarize, or repeat another participant's answer. The other participants will reply in their own separate turns.]`,
      }
    }
  }

  return {
    agentPrompts,
    messages: agentMessages,
    enabledSkills: agentSkills,
    mcpServers: agentMcp,
    httpTools: agentTools,
    knowledgeConfig: agentKnowledge,
  }
}

/** Search an agent's knowledge bases with what the user typed. Returns null when there is nothing to add. */
async function retrieveKnowledge(knowledgeConfig, query) {
  const enabledKbIds = Object.entries(knowledgeConfig?.knowledgeBases || {})
    .filter(([, cfg]) => cfg.enabled !== false)
    .map(([kbId]) => kbId)
  if (!query?.trim() || enabledKbIds.length === 0) return null
  const matches = []
  for (const kbId of enabledKbIds) {
    try {
      const result = await queryRAG({ query, knowledgeBaseId: kbId, topK: 5 })
      if (result.success) matches.push(...result.matches)
    } catch (err) {
      logger.error('RAG kb query error (non-fatal)', { kbId, error: err.message })
    }
  }
  matches.sort((a, b) => (b.score || 0) - (a.score || 0))
  return matches.length ? matches.slice(0, 5) : null
}

/**
 * Context for a run that does not come from the chat window (messaging, scheduled tasks): the same
 * assembly, loaded from disk. `userId` stands for the sender, who is not the app's owner.
 */
async function buildExternalContext({ agent, groupIds = [], messages, userId, config }) {
  assertBuiltinRuntime(agent, config)
  const { loadSkillPrompts } = require('./skills')
  const allData = {
    agents: normalizeAgents(ds.readAgentsCompat()),
    mcpServers: normalizeMcpServers(ds.readJSON(ds.paths().MCP_SERVERS_FILE, [])),
    tools: normalizeTools(ds.readJSON(ds.paths().TOOLS_FILE, {})),
    knowledgeCfg: ds.readJSON(ds.paths().KNOWLEDGE_FILE, {}),
    enabledSkills: await loadSkillPrompts(config.skillsPath || ''),
  }
  const context = _buildAgentContext(agent, groupIds, messages, { externalUserId: userId }, allData)
  const ragContext = await retrieveKnowledge(context.knowledgeConfig, recentUserTexts(messages)[0])
  return { ...context, ragContext }
}

/**
 * Build per-agent isolated agentRuns[] from disk-read data.
 * allData = { agents[], mcpServers[], tools[], knowledgeCfg{}, enabledSkills[] }
 */
function _buildAgentRuns(respondingIds, groupIds, baseCfg, rawMessages, targetChatMeta, allData) {
  const agentsById = Object.fromEntries((allData.agents || []).map(a => [a.id, a]))

  return respondingIds.map(pid => {
    const originalAgent = agentsById[pid]
    if (!originalAgent) return null
    const agent = require('../agent/chatAgentOverrides').applyChatAgentOverrides(originalAgent, targetChatMeta.agentOverrides?.[pid])

    const external = externalSettings(agent, baseCfg)
    if (external) {
      const agentPrompts = _externalPrompts(pid, allData.agents, targetChatMeta)
      if (Object.prototype.hasOwnProperty.call(agent, 'memoryOverride')) agentPrompts.memoryOverride = agent.memoryOverride
      return {
        agentId:   pid,
        agentName: agent.name,
        external,
        systemPrompt: agent.externalOptions?.sendAgentDefinition === false ? null : (agent.prompt || null),
        externalSkills: agent.externalOptions?.sendClanKitSkills === false ? [] : _injectAlwaysOnSkills(
          _filterByRequired(allData.enabledSkills || [], agent.requiredSkillIds ?? []), allData.enabledSkills || [], ds.paths().DATA_DIR),
        externalMcp: agent.externalOptions?.sendClanKitMcp === false ? [] : _filterByRequired(allData.mcpServers || [], agent.requiredMcpServerIds ?? []).filter(server => server.enabled !== false),
        nativeMcp: agent.externalOptions?.useNativeMcp !== false,
        nativeSkills: agent.externalOptions?.useNativeSkills !== false,
        knowledgeConfig: agent.externalOptions?.sendKnowledge === false ? null : _buildAgentKnowledgeConfig(agent, allData.knowledgeCfg || {}),
        externalKnowledge: agent.externalOptions?.sendKnowledge !== false,
        sendAgentDefinition: agent.externalOptions?.sendAgentDefinition !== false,
        // Missing options preserve the behavior of existing external members.
        externalClanKitTools: agent.externalOptions?.sendClanKitTools !== false,
        externalTools: agent.externalOptions?.sendClanKitTools === false ? [] : _filterByRequired(allData.tools || [], agent.requiredToolIds ?? []),
        externalMemory: agent.externalOptions?.sendMemory !== false,
        roster:    groupIds.map(id => agentsById[id]).filter(Boolean).map(a => ({ id: a.id, name: a.name, description: a.description || '' })),
        isGroup:   groupIds.length > 1,
        enabledSkills: [],
        agentPrompts,
        messages:  rawMessages,
      }
    }

    const agentCfg = { ...baseCfg }

    // Apply per-chat model override if present (takes priority over agent global default)
    const perChatOverride = targetChatMeta.agentModelOverrides?.[pid]
    const resolvedProvider = targetChatMeta.agentOverrides?.[pid]?.providerId || perChatOverride?.provider || agent.providerId || null
    const resolvedModel    = targetChatMeta.agentOverrides?.[pid]?.modelId || perChatOverride?.model || agent.modelId || null

    const isBuiltinOrDefault = agent.isBuiltin || agent.isDefault
    const hasGlobalProvider = baseCfg.providers?.some(p => p.apiKey)
    if (!resolvedProvider && !isBuiltinOrDefault && !hasGlobalProvider) return null
    // Non-builtin agents must have a model configured
    if (!isBuiltinOrDefault && !resolvedModel) {
      logger.warn('Skipping agent — no model configured', { agentId: pid, agentName: agent.name })
      return { _skipError: `Agent "${agent.name}" has no model configured. Please set a model in Agent settings.` }
    }

    const effectiveProvider = resolvedProvider || baseCfg.defaultProvider || 'anthropic'
    _applyProviderCredsToConfig(agentCfg, effectiveProvider)
    if (resolvedModel) {
      agentCfg.customModel = resolvedModel
    } else {
      // No explicit model on agent — use provider's configured default model
      const providerEntry = (baseCfg.providers || []).find(p => p.type === effectiveProvider || p.id === effectiveProvider)
      if (providerEntry?.model) agentCfg.customModel = providerEntry.model
    }
    agentCfg.reasoningEffort = agent.externalOptions?.effort || null
    const chatOverride = targetChatMeta.agentOverrides?.[pid]
    if (perChatOverride || chatOverride?.providerId || chatOverride?.modelId) {
      // Kept on the config so preparing the loop does not return to the agent's saved model.
      agentCfg.chatModel = { providerId: effectiveProvider, modelId: agentCfg.customModel || null }
    }
    // Pass model context window from Vue metadata (if known).
    // Use the actually-resolved model (which may come from provider defaults
    // or Anthropic's activeModel fallback) rather than agent.modelId alone.
    const finalModel = agentCfg.customModel || resolvedModel || _inferAnthropicModel(agentCfg)
    const ctxWindows = targetChatMeta.modelContextWindows
    const providerEntry = (baseCfg.providers || []).find(p => p.type === effectiveProvider || p.id === effectiveProvider)
    if (providerEntry?.type === 'openai_chatgpt') {
      agentCfg.modelContextWindow = targetChatMeta.chatgptContextWindows?.[providerEntry.id]?.[finalModel] || null
    } else if (finalModel && ctxWindows?.[finalModel]) {
      agentCfg.modelContextWindow = ctxWindows[finalModel]
    } else if (finalModel && !agentCfg.modelContextWindow) {
      agentCfg.modelContextWindow = _fallbackContextWindow(finalModel, effectiveProvider)
    }

    const context = _buildAgentContext(agent, groupIds, rawMessages, targetChatMeta, allData)
    if (Object.prototype.hasOwnProperty.call(agent, 'memoryOverride')) {
      context.agentPrompts.memoryOverride = agent.memoryOverride
      agentCfg.excludedToolNames = [...new Set([...(agentCfg.excludedToolNames || []), 'read_memory', 'update_memory'])]
    }

    return {
      agentId:      pid,
      agentName:    agent.name,
      config:       JSON.parse(JSON.stringify(agentCfg)),
      enabledAgents: [],
      enabledSkills: JSON.parse(JSON.stringify(context.enabledSkills)),
      agentPrompts:  JSON.parse(JSON.stringify(context.agentPrompts)),
      mcpServers:    JSON.parse(JSON.stringify(context.mcpServers)),
      httpTools:     JSON.parse(JSON.stringify(context.httpTools)),
      knowledgeConfig: context.knowledgeConfig ? JSON.parse(JSON.stringify(context.knowledgeConfig)) : null,
      messages:     context.messages,
    }
  }).filter(Boolean)
}

/** The files a user message was sent with travel with it, so later turns still see them. */
const _files = m => (m.role === 'user' && m.attachments?.length ? { attachments: m.attachments } : {})

/** The member whose message the user quoted: a quote starts with the sender's name. */
function _quotedMember(text, members) {
  const name = /^> \*\*(.+?):\*\*/.exec(text || '')?.[1]
  return members.find(member => member.name === name)?.id || null
}

const _lastSpeaker = (messages, memberIds) => {
  const message = [...messages].reverse().find(item => item.role === 'assistant' && memberIds.includes(item._agentId || item.agentId))
  return message?._agentId || message?.agentId || null
}

/**
 * Show a participant's last reply to the next speaker as the message it has to answer. The reply is
 * moved into a user message, not repeated, followed by the turn-passing rule and any round guidance.
 * Returns that message's text, or null when the history already ends with a user message.
 */
function _handOver(messages, agentName, otherNames, guidance = '') {
  const last = messages[messages.length - 1]
  if (!last) return null
  const note = guidance ? `\n\n${guidance}` : ''
  if (last.role !== 'assistant') {
    messages[messages.length - 1] = { ...last, content: `${last.content}${note}` }
    return null
  }
  const content = `${last.content}\n\n[${agentName}, you have been addressed above. Write ONLY your own single reply — do NOT write dialogue or lines for any other participant. If you genuinely need another participant's reply — asking a question, sending work back for rework, returning work you revised on request so it can be checked again, or any "let me know when done" / "fix this and tell me" intent — you MUST end your turn with ${otherNames} to pass the turn explicitly. Without an @mention the conversation closes silently, even if your text implies someone should respond ("叫我" / "tell me" / "let me know" alone is NOT enough — the system only routes on explicit @). If the message above asks you to fix or revise your work, make the change and end your reply with ${otherNames} (whoever asked), so it can be checked again: that revision is not a final answer. If the topic is genuinely concluded, you are giving a final answer, or there is nothing more to discuss, simply end your reply without any @mention — the conversation will close naturally. If you are reviewing work and there are no concrete remaining issues, say it is approved / complete and end without any @mention. Do NOT keep the loop going with generic follow-ups.]${note}`
  messages[messages.length - 1] = { role: 'user', content }
  return content
}

/** What an author gets back of its own earlier message: its files, or the tools it ran. */
const _own = m => ({ ..._files(m), ...(m.role === 'assistant' && m.toolCalls?.length ? { toolCalls: m.toolCalls } : {}) })

/** What an agent is shown of another agent's reply: without that agent's private tool results. */
const _peerView = m => m._peerContent ?? m.content

/**
 * Build identity-aware API messages for single-agent path.
 * Prefixes messages from previous agents with [AgentName]: to prevent identity confusion.
 */
function _buildIdentityAwareMessages(rawMessages, currentSysId, currentUsrId, agentsById) {
  const prevSysIds = new Set()
  const prevUsrIds = new Set()
  for (const m of rawMessages) {
    if (m.role === 'assistant') { const id = m._agentId || m.agentId; if (id && id !== currentSysId) prevSysIds.add(id) }
    if (m.role === 'user')      { const id = m._userAgentId || m.userAgentId; if (id && id !== currentUsrId) prevUsrIds.add(id) }
  }
  const hasSysSwitch = prevSysIds.size > 0
  const hasUsrSwitch = prevUsrIds.size > 0
  return rawMessages.map(m => {
    let content = m.content
    const msgAgentId = m._agentId || m.agentId || null
    const msgUsrId   = m._userAgentId || m.userAgentId || null
    if (m.role === 'assistant') {
      if (msgAgentId && msgAgentId !== currentSysId) {
        const prev = agentsById[msgAgentId]
        content = `[${prev?.name || 'Previous Assistant'}]: ${_peerView(m)}`
      } else if (!msgAgentId && hasSysSwitch) {
        content = `[Previous Assistant]: ${_peerView(m)}`
      }
    } else if (m.role === 'user') {
      if (msgUsrId && msgUsrId !== currentUsrId) {
        const prev = agentsById[msgUsrId]
        content = `[${prev?.name || 'Previous User'}]: ${content}`
      } else if (!msgUsrId && hasUsrSwitch) {
        content = `[Previous User]: ${content}`
      }
    }
    const result = { role: m.role, content, ..._files(m) }
    return result
  })
}

/**
 * Record a reply as the chat window shows it: split where the user's added messages were read, so
 * other members are not sent the same text again.
 */
function _recordReply(trackMessages, { agentId, text = '', steers = [] }) {
  const reply = content => { if (content.trim()) trackMessages.push({ role: 'assistant', agentId, content }) }
  let from = 0
  for (const { at, message } of steers) {
    reply(text.slice(from, at))
    from = Math.max(from, at)
    // A message sent to several members appears once.
    if (!trackMessages.some(existing => existing._messageId === message._messageId)) trackMessages.push(message)
  }
  reply(from ? text.slice(from) : text)
}

/** Add a message to the reply a member is working on, whichever runtime drives it. */
async function _steerReply({ chatId, agentId, messageId, text, attachments = [] }) {
  const loop = activeLoops.get(`${chatId}:${agentId}`)
  if (loop instanceof AgentLoop) {
    if (!text?.trim() && !attachments.length) return { success: false, error: 'The message is empty.' }
    const { outcome } = loop.steer(text || '', attachments, messageId)
    return outcome === 'injected' ? { success: true, outcome } : { success: false, outcome, error: 'The reply had already finished.' }
  }
  return steerMember({ chatId, agentId, messageId, text, attachments })
}

const _externalRegistry = { registerLoop, unregisterLoop, consumePendingStop, isChatCancelled }

/** Send an external member's chunk to the chat window, with the same notification as builtin agents. */
function _sendExternalChunk(event, chatId, chunk, config) {
  if (!event.sender.isDestroyed()) event.sender.send('agent:chunk', { chatId, chunk })
  if (chunk.type === 'permission_request') {
    notifier.notifyPermissionRequest({ chatId, agentName: chunk.agentName, toolName: chunk.toolName, config })
  }
}

// Register memory:* IPC handlers now that runMemoryExtraction is defined
function register() {
ipcMain.handle('external:compact', async (event, { chatId, agentId }) => {
  const config = ds.readJSON(ds.paths().CONFIG_FILE, {})
  const agent = normalizeAgents(ds.readAgentsCompat()).find(item => item.id === agentId)
  const external = externalSettings(agent, config)
  if (!chatId || !external) return { success: false, reason: 'failed' }
  const chat = getChatStore(ds.paths().DATA_DIR).getChatMeta(chatId) || {}
  const meta = { ...chat, aiDocEnabled: chat.mode === 'productivity' && chat.useAiDoc !== false }
  const agents = normalizeAgents(ds.readAgentsCompat())
  const skills = await require('./skills').loadSkillPrompts(config.skillsPath || '')
  const runs = _buildAgentRuns([agentId], chat.groupAgentIds?.length ? chat.groupAgentIds : [agentId], config, [], meta, {
    agents, enabledSkills: skills, mcpServers: normalizeMcpServers(ds.readJSON(ds.paths().MCP_SERVERS_FILE, [])),
    tools: normalizeTools(ds.readJSON(ds.paths().TOOLS_FILE, {})), knowledgeCfg: ds.readJSON(ds.paths().KNOWLEDGE_FILE, {}),
  })
  return runExternalCompact({ chatId, agentId, agentName: agent.name, ...external, run: runs[0], chatMeta: meta, config, dataDir: ds.paths().DATA_DIR, registry: _externalRegistry, emit: chunk => _sendExternalChunk(event, chatId, chunk, config) })
})

ipcMain.handle('agent:run', async (event, { chatId, messages, config, enabledAgents, enabledSkills, currentAttachments, agentPrompts, mcpServers, httpTools, agentRuns, knowledgeConfig, injectedPlan, chatPermissionMode, chatAllowList, chatDangerOverrides }) => {
  const refusal = externalRefusal(
    [agentPrompts?.systemAgentId, ...(agentRuns || []).map(run => run.agentId)].filter(Boolean),
    normalizeAgents(ds.readAgentsCompat()),
    ds.readJSON(ds.paths().CONFIG_FILE, {}),
  )
  if (refusal) return { success: false, error: refusal }
  const normalizedIncomingConfig = _normalizeLoopConfig(config, agentPrompts?.systemAgentId || null)
  logger.agent('IPC agent:run received', { chatId, model: normalizedIncomingConfig?.customModel || normalizedIncomingConfig?.anthropic?.activeModel || normalizedIncomingConfig?.activeModel, msgCount: messages?.length, agentRuns: agentRuns?.length || 0 })
  logger.agent('config', {
    provider: normalizedIncomingConfig?.provider?.type || normalizedIncomingConfig?._resolvedProvider || normalizedIncomingConfig?.defaultProvider || _detectModelProviderType(normalizedIncomingConfig?.customModel) || 'anthropic',
    model: normalizedIncomingConfig?.customModel || normalizedIncomingConfig?.anthropic?.activeModel,
    hasKey: !!(normalizedIncomingConfig?.openaiApiKey || normalizedIncomingConfig?.apiKey),
  })

  // If this chat already has a running loop, stop it first
  for (const [key, loop] of activeLoops) {
    if (key === chatId || key.startsWith(chatId + ':')) {
      loop.stop()
      activeLoops.delete(key)
    }
  }

  // -- RAG retrieval helper: query local knowledge bases for a given config + messages --
  async function queryRagContext(kCfg, msgs) {
    if (!kCfg) return null
    // Merge with file-based config so we always have the latest knowledgeBases
    const fileCfg = ds.readJSON(ds.paths().KNOWLEDGE_FILE, {})
    if (!kCfg.knowledgeBases || Object.keys(kCfg.knowledgeBases).length === 0) {
      kCfg.knowledgeBases = fileCfg.knowledgeBases || {}
    }

    try {
      const lastUserMsg = [...msgs].reverse().find(m => m.role === 'user')
      const queryText = typeof lastUserMsg?.content === 'string'
        ? lastUserMsg.content
        : (Array.isArray(lastUserMsg?.content)
          ? lastUserMsg.content.filter(b => b.type === 'text').map(b => b.text).join(' ')
          : '')

      if (!queryText.trim()) return null

      const enabledKbIds = Object.entries(kCfg.knowledgeBases || {})
        .filter(([, cfg]) => cfg.enabled !== false)
        .map(([kbId]) => kbId)

      if (enabledKbIds.length === 0) return null

      logger.agent('RAG query', { chatId, queryLen: queryText.length, knowledgeBases: enabledKbIds })
      const allMatches = []
      for (const kbId of enabledKbIds) {
        try {
          const ragResult = await queryRAG({ query: queryText, knowledgeBaseId: kbId, topK: 5 })
          if (ragResult.success && ragResult.matches.length > 0) {
            allMatches.push(...ragResult.matches)
          }
        } catch (kbErr) {
          logger.error('RAG kb query error (non-fatal)', { chatId, kbId, error: kbErr.message })
        }
      }
      if (allMatches.length > 0) {
        allMatches.sort((a, b) => (b.score || 0) - (a.score || 0))
        const result = allMatches.slice(0, 5)
        logger.agent('RAG matches found', { chatId, count: result.length, topScore: result[0]?.score })
        return result
      }
      return null
    } catch (err) {
      logger.error('RAG retrieval error (non-fatal)', { chatId, error: err.message })
      return null
    }
  }

  // -- Single agent: query RAG once using top-level knowledgeConfig --
  const singleAgentRagContext = agentRuns && agentRuns.length >= 1 ? null : await queryRagContext(knowledgeConfig, messages)

  // -- Group chat: one or more agent runs (concurrent) --
  if (agentRuns && agentRuns.length >= 1) {
    logger.agent('Group chat mode (concurrent)', { chatId, agentCount: agentRuns.length })
    const baseMessages = [...messages]

    // Emit all agent_start events upfront so UI creates all message bubbles immediately
    for (const run of agentRuns) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', {
          chatId,
          chunk: { type: 'agent_start', agentId: run.agentId, agentName: run.agentName }
        })
      }
    }

    // Launch all agent loops concurrently
    const groupCfg = ds.readJSON(ds.paths().CONFIG_FILE, {})
    const promises = agentRuns.map(run => {
      const loopKey = `${chatId}:${run.agentId}`
      const loopConfig = _normalizeLoopConfig({ ...(run.config || normalizedIncomingConfig), agentArtifactsDir: ds.paths().AGENT_ARTIFACTS_DIR }, run.agentId)
      if (injectedPlan) loopConfig.injectedPlan = injectedPlan
      loopConfig.sandboxConfig = groupCfg.sandboxConfig || defaultSandbox()
      loopConfig.chatPermissionMode = chatPermissionMode || 'inherit'
      loopConfig.chatAllowList = chatAllowList || []
      // Global maxOutputTokens removed — output cap now flows from per-model
      // catalog → family heuristic. Stale config.json values must NOT bottleneck.
      loopConfig.smtpConfig = groupCfg.smtp || null
      // Inject config-backed paths — all agents share the same global paths
      loopConfig.dataPath     = ds.paths().DATA_DIR
      loopConfig.artifactPath = groupCfg.artifactPath || groupCfg.artyfactPath || ''
      loopConfig.skillsPath   = groupCfg.skillsPath   || ''
      loopConfig.DoCPath      = groupCfg.DoCPath      || ''
      loopConfig.memoryDir    = ds.paths().MEMORY_DIR
      loopConfig.chatId       = chatId
      _attachContextDeps(loopConfig, groupCfg)
      _injectCachedModelMaxOutputTokens(loopConfig)
      const loopConfigError = _validateLoopConfig(loopConfig)
      if (loopConfigError) {
        logger.error('agent:run invalid group loop config', { chatId, agentId: run.agentId, error: loopConfigError })
        throw new Error(loopConfigError)
      }

      if (pendingStops.has(chatId)) {
        pendingStops.delete(chatId)
        logger.agent('agent:run — pendingStop found, skipping loop', { chatId, agentId: run.agentId })
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_end', agentId: run.agentId, agentName: run.agentName } })
        }
        return async () => ({ agentId: run.agentId, agentName: run.agentName, success: false, error: 'Cancelled before start', text: '' })
      }

      return (async () => {
        let activeLoop = null
        try {
          // Query RAG per-agent using agent's own knowledgeConfig
          const runRagContext = await queryRagContext(run.knowledgeConfig ? { ...run.knowledgeConfig } : null, baseMessages)

          // Inject pending memory facts for conversational confirmation (one-shot per run)
          const runAgentPrompts = run.agentPrompts || agentPrompts
          const pendingBlock = runAgentPrompts && !Object.prototype.hasOwnProperty.call(runAgentPrompts, 'memoryOverride') && _takePendingMemory(chatId)
          if (pendingBlock) runAgentPrompts.systemAgentPrompt = `${runAgentPrompts.systemAgentPrompt || ''}\n\n${pendingBlock}`
          // Use per-agent messages if provided (includes speaker tags for other agents).
          // Falls back to global baseMessages for backward compatibility.
          const runMessages = run.messages || baseMessages
          const result = await withIsolatedAgentLoop({
            loopConfig,
            registrationKey:  loopKey,
            registrationMeta: { chatId, agentId: run.agentId, agentName: run.agentName, isGroup: true },
            systemAgentId:    run.agentId,
          }, async (loop) => {
            activeLoop = loop
            return await loop.run(
              runMessages,
              run.enabledAgents ?? enabledAgents,
              run.enabledSkills ?? enabledSkills,
              (chunk) => {
                if (!event.sender.isDestroyed()) {
                  event.sender.send('agent:chunk', {
                    chatId,
                    chunk: { ...chunk, agentId: run.agentId, agentName: run.agentName }
                  })
                }
              },
              currentAttachments,
              runAgentPrompts,
              run.mcpServers ?? mcpServers,
              run.httpTools ?? httpTools,
              runRagContext
            )
          })
          return { agentId: run.agentId, agentName: run.agentName, success: true, result }
        } catch (err) {
          logger.error('agent:run agent error', { chatId, agentId: run.agentId, error: err.message })
          return { agentId: run.agentId, agentName: run.agentName, success: false, error: err.message }
        } finally {
          // Emit agent_end
          if (!event.sender.isDestroyed()) {
            event.sender.send('agent:chunk', {
              chatId,
              chunk: { type: 'agent_end', agentId: run.agentId, agentName: run.agentName }
            })
          }
          // Snapshot capture before helper-cleared registration is gone.
          // Helper already removed loopKey from activeLoops, so read from
          // our local reference.
          if (activeLoop) {
            try { lastContextSnapshots.set(loopKey, activeLoop.getContextSnapshot()) } catch {}
            // Persist cumulative usage
            const _pMetrics  = activeLoop.contextManager.getMetrics()
            const _pProvider = (run.config || config).defaultProvider || 'anthropic'
            const _pModel    = activeLoop.anthropicClient.resolveModel()
            accumulateUsage(chatId, {
              inputTokens:         _pMetrics.inputTokens         || 0,
              outputTokens:        _pMetrics.outputTokens        || 0,
              cacheCreationTokens: _pMetrics.cacheCreationInputTokens || 0,
              cacheReadTokens:     _pMetrics.cacheReadInputTokens     || 0,
            }, _pProvider, _pModel).catch(() => {})
          }
        }
      })()
    })

    const results = await Promise.all(promises)

    // Build a combined context snapshot for the inspector (uses first agent's snapshot as base)
    const agentSnapshots = agentRuns.map(run => {
      const key = `${chatId}:${run.agentId}`
      const snap = lastContextSnapshots.get(key)
      return snap ? { agentName: run.agentName, ...snap } : null
    }).filter(Boolean)
    if (agentSnapshots.length > 0) {
      const base = { ...agentSnapshots[0] }
      base.model = agentSnapshots.map(s => `${s.agentName}: ${s.model || 'default'}`).join(' | ')
      lastContextSnapshots.set(chatId, base)
    }

    // Fire-and-forget memory extraction for group chat -- pass all participants for routing
    // N=10 trigger: only extract when at least 10 new messages since last extraction
    const memoryRuns = agentRuns.filter(_usesMemory)
    if (memoryRuns.length > 0) {
      const prevCount = lastExtractedMsgCount.get(chatId) || 0
      if (messages.length - prevCount >= 10) {
        lastExtractedMsgCount.set(chatId, messages.length)
        const groupParticipants = memoryRuns.map(r => ({ id: r.agentId, name: r.agentName, type: 'system' }))
        runMemoryExtraction(event, chatId, messages, config, memoryRuns[0].agentPrompts || agentPrompts, groupParticipants, prevCount)
      }
    }

    return { success: true, results }
  }

  // -- Single agent (backward compat) --
  const fullCfg = ds.readJSON(ds.paths().CONFIG_FILE, {})
  const loopConfig = _normalizeLoopConfig({ ...normalizedIncomingConfig, agentArtifactsDir: ds.paths().AGENT_ARTIFACTS_DIR }, agentPrompts?.systemAgentId || null)
  if (injectedPlan) loopConfig.injectedPlan = injectedPlan
  loopConfig.sandboxConfig = fullCfg.sandboxConfig || defaultSandbox()
  loopConfig.chatPermissionMode = chatPermissionMode || 'inherit'
  loopConfig.chatAllowList = chatAllowList || []
  loopConfig.chatDangerOverrides = chatDangerOverrides || []
  // Global maxOutputTokens removed — see comment in agent.js earlier call site
  loopConfig.smtpConfig = fullCfg.smtp || null
  // Inject config-backed paths so the agent always has them regardless of what the renderer sent
  loopConfig.dataPath     = ds.paths().DATA_DIR
  loopConfig.artifactPath = fullCfg.artifactPath || fullCfg.artyfactPath || ''
  loopConfig.skillsPath   = fullCfg.skillsPath   || ''
  loopConfig.DoCPath      = fullCfg.DoCPath      || ''
  loopConfig.memoryDir    = ds.paths().MEMORY_DIR
  loopConfig.chatId       = chatId
  _attachContextDeps(loopConfig, fullCfg)
  _injectCachedModelMaxOutputTokens(loopConfig)
  // Note: withIsolatedAgentLoop below will normalize + validate again, but we
  // keep this early check so caller gets a fast {success:false} return rather
  // than a thrown error.
  const loopConfigError = _validateLoopConfig(loopConfig)
  if (loopConfigError) {
    logger.error('agent:run invalid loop config', { chatId, error: loopConfigError })
    return { success: false, error: loopConfigError }
  }

  logger.agent('run start', { chatId, model: loopConfig.customModel || loopConfig.anthropic?.activeModel || loopConfig.activeModel, msgCount: messages.length, agents: enabledAgents?.length || 0, skills: (enabledSkills || []).map(s => s.id) })

  // Inject pending memory facts for conversational confirmation (one-shot per run)
  const singlePending = pendingMemoryFacts.get(chatId)
  if (singlePending?.length > 0 && !Object.prototype.hasOwnProperty.call(agentPrompts || {}, 'memoryOverride')) {
    pendingMemoryFacts.delete(chatId)
    const block = [
      '\n\n[MEMORY PENDING CONFIRMATION]',
      'The following facts were observed but need user confirmation.',
      'At an appropriate moment, naturally ask the user if they want you to remember them.',
      'If confirmed, call update_memory. Do not be abrupt — integrate naturally.',
      ...singlePending.map(p => `- [${p.section}] ${p.entry} (for ${p.target})`),
      '[/MEMORY PENDING CONFIRMATION]',
    ].join('\n')
    if (!agentPrompts) agentPrompts = {}
    agentPrompts.systemAgentPrompt = (agentPrompts.systemAgentPrompt || '') + block
  }

  // Stamp solo-path chunks with the speaking agent's id/name so the renderer
  // (e.g. max_tokens_reached banner → "Raise output cap") can resolve which
  // model truncated without falling back to chat.systemAgentId. Matches the
  // groupchat wrapper at runGroupRound's onChunk for consistency.
  const _soloAgentId   = agentPrompts?.systemAgentId || null
  const _soloAgentName = null
  let activeLoop = null
  try {
    const result = await withIsolatedAgentLoop({
      loopConfig,
      registrationKey:  chatId,
      registrationMeta: { chatId, agentId: _soloAgentId, agentName: null, isGroup: false },
      systemAgentId:    _soloAgentId,
    }, async (loop) => {
      activeLoop = loop
      return await loop.run(
        messages,
        enabledAgents,
        enabledSkills,
        (chunk) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('agent:chunk', { chatId, chunk: { ...chunk, agentId: chunk.agentId || _soloAgentId, agentName: chunk.agentName || _soloAgentName } })
          }
        },
        currentAttachments,
        agentPrompts,
        mcpServers,
        httpTools,
        singleAgentRagContext
      )
    })
    logger.agent('run done', { chatId, success: result !== undefined, resultLen: typeof result === 'string' ? result.length : 0 })
    // Persist cumulative usage to chat JSON
    const _usageMetrics = activeLoop.contextManager.getMetrics()
    const _provider = loopConfig.defaultProvider || loopConfig._resolvedProvider || _detectModelProviderType(loopConfig.customModel) || 'anthropic'
    const _model    = activeLoop.anthropicClient.resolveModel()
    accumulateUsage(chatId, {
      inputTokens:         _usageMetrics.inputTokens         || 0,
      outputTokens:        _usageMetrics.outputTokens        || 0,
      cacheCreationTokens: _usageMetrics.cacheCreationInputTokens || 0,
      cacheReadTokens:     _usageMetrics.cacheReadInputTokens     || 0,
    }, _provider, _model).catch(() => {})
    // Fire-and-forget memory extraction -- N=10 trigger: only when 10+ new messages since last extraction
    const prevCount = lastExtractedMsgCount.get(chatId) || 0
    if (messages.length - prevCount >= 10 && !Object.prototype.hasOwnProperty.call(agentPrompts || {}, 'memoryOverride')) {
      lastExtractedMsgCount.set(chatId, messages.length)
      const singleParticipants = agentPrompts?.systemAgentId
        ? [{ id: agentPrompts.systemAgentId, name: agentPrompts.groupChatContext?.agentName || 'Assistant', type: 'system' }]
        : null
      runMemoryExtraction(event, chatId, messages, config, agentPrompts, singleParticipants, prevCount)
    }
    return { success: true, result }
  } catch (err) {
    logger.error('agent:run error', { chatId, error: err.message })
    return { success: false, error: err.message }
  } finally {
    // Snapshot capture before activeLoops cleanup. Helper has already
    // unregistered by this point, so read snapshot from our local reference.
    if (activeLoop) {
      try { lastContextSnapshots.set(chatId, activeLoop.getContextSnapshot()) } catch {}
    }
  }
})

ipcMain.handle('agent:accumulate-voice-usage', async (_, { chatId, usage }) => {
  await accumulateUsage(chatId, usage)
  return true
})

// ── Run additional agents for a chat WITHOUT stopping existing loops ──────────
// Used by the renderer for the idle-agent queue path (new message while agents running).
// Accepts minimal params — builds agentRuns from disk data internally.
ipcMain.handle('agent:run-additional', async (event, {
  chatId, messages, agentIds, currentAttachments, groupIds,
  targetChatMeta, enabledSkills,
}) => {
  if (!agentIds || agentIds.length === 0) return { success: false, error: 'agentIds required' }
  logger.agent('IPC agent:run-additional received', { chatId, agentIds })

  // Read from disk
  const fullCfg     = ds.readJSON(ds.paths().CONFIG_FILE, {})
  const agentsData  = normalizeAgents(ds.readAgentsCompat())
  const mcpData     = normalizeMcpServers(ds.readJSON(ds.paths().MCP_SERVERS_FILE, []))
  const toolsData   = normalizeTools(ds.readJSON(ds.paths().TOOLS_FILE, {}))
  const knowledgeData = ds.readJSON(ds.paths().KNOWLEDGE_FILE, {})
  const meta = targetChatMeta || {}

  const agentRuns = _buildAgentRuns(agentIds, groupIds || agentIds, fullCfg, messages || [], meta, {
    agents: agentsData, mcpServers: mcpData, tools: toolsData,
    knowledgeCfg: knowledgeData, enabledSkills: enabledSkills || [],
  })

  // Skip agents that already have a running loop (safety guard)
  const filteredRuns = agentRuns.filter(run => {
    const loopKey = `${chatId}:${run.agentId}`
    if (activeLoops.has(loopKey)) {
      logger.agent('Skipping already-running agent', { chatId, agentId: run.agentId })
      return false
    }
    return true
  })
  if (filteredRuns.length === 0) return { success: true, results: [] }

  const baseMessages = [...(messages || [])]
  const groupCfg = fullCfg

  for (const run of filteredRuns) {
    if (!event.sender.isDestroyed()) {
      event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_start', agentId: run.agentId, agentName: run.agentName } })
    }
  }

  const promises = filteredRuns.map(run => {
    if (run.external) {
      return runExternalMember({
        run: { ...run, messages: baseMessages, attachments: currentAttachments || [] },
        chatId, chatMeta: meta, config: groupCfg, dataDir: ds.paths().DATA_DIR,
        emit: chunk => _sendExternalChunk(event, chatId, chunk, groupCfg),
        registry: _externalRegistry, retrieveKnowledge,
        summarize: groupCfg.utilityModel?.provider && groupCfg.utilityModel?.model ? _buildUtilityModelCaller(groupCfg, chatId) : null,
        memoryConfirmation: _usesMemory(run) ? _takePendingMemory(chatId) : null,
      })
    }
    const loopKey = `${chatId}:${run.agentId}`
    const loopConfig = { ...(run.config || groupCfg), agentArtifactsDir: ds.paths().AGENT_ARTIFACTS_DIR }
    loopConfig.sandboxConfig       = groupCfg.sandboxConfig || defaultSandbox()
    loopConfig.chatPermissionMode  = meta.permissionMode || 'inherit'
    loopConfig.chatAllowList       = meta.chatAllowList || []
    loopConfig.chatDangerOverrides = meta.chatDangerOverrides || []
    // Global maxOutputTokens removed — see comment in agent.js earlier call site
    // Chat-level effort override (Anthropic thinking tier). Null means inherit
    // from provider; applyProviderCredsToConfig resolves the final value.
    if (meta.effort) loopConfig.effort = meta.effort
    loopConfig.smtpConfig          = groupCfg.smtp || null
    loopConfig.dataPath            = ds.paths().DATA_DIR
    loopConfig.artifactPath        = groupCfg.artifactPath || groupCfg.artyfactPath || ''
    loopConfig.skillsPath          = groupCfg.skillsPath || ''
    loopConfig.DoCPath             = groupCfg.DoCPath || ''
    loopConfig.memoryDir           = ds.paths().MEMORY_DIR
    loopConfig.chatId              = chatId
    _attachContextDeps(loopConfig, groupCfg)
    loopConfig.mode                = meta.mode || 'chat'
    loopConfig.chatTitle = meta.chatTitle || null
    loopConfig.chatWorkingPath     = meta.chatWorkingPath || null
    loopConfig.aiDocEnabled          = meta.aiDocEnabled !== false
    loopConfig.modeTransitionPending = meta.modeTransitionPending || null
    _injectCachedModelMaxOutputTokens(loopConfig)

    if (pendingStops.has(chatId)) {
      pendingStops.delete(chatId)
      logger.agent('agent:run-additional — pendingStop found, skipping loop', { chatId, agentId: run.agentId })
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_end', agentId: run.agentId, agentName: run.agentName } })
      }
      return async () => ({ agentId: run.agentId, agentName: run.agentName, success: false, error: 'Cancelled before start', text: '' })
    }

    return (async () => {
      let activeLoop = null
      try {
        // RAG
        const runRagContext = await (async () => {
          if (!run.knowledgeConfig) return null
          try {
            const kCfg = { ...run.knowledgeConfig }
            const fileCfg = ds.readJSON(ds.paths().KNOWLEDGE_FILE, {})
            if (!kCfg.knowledgeBases || Object.keys(kCfg.knowledgeBases).length === 0) kCfg.knowledgeBases = fileCfg.knowledgeBases || {}
            const lastUserMsg = [...baseMessages].reverse().find(m => m.role === 'user')
            const queryText = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content
              : (Array.isArray(lastUserMsg?.content) ? lastUserMsg.content.filter(b => b.type === 'text').map(b => b.text).join(' ') : '')
            if (!queryText.trim()) return null
            const enabledKbIds = Object.entries(kCfg.knowledgeBases || {}).filter(([, c]) => c.enabled !== false).map(([kbId]) => kbId)
            if (enabledKbIds.length === 0) return null
            const allMatches = []
            for (const kbId of enabledKbIds) {
              try {
                const r = await queryRAG({ query: queryText, knowledgeBaseId: kbId, topK: 5 })
                if (r.success && r.matches.length > 0) allMatches.push(...r.matches)
              } catch {}
            }
            if (allMatches.length > 0) { allMatches.sort((a, b) => (b.score || 0) - (a.score || 0)); return allMatches.slice(0, 5) }
            return null
          } catch { return null }
        })()

        const runAgentPrompts = run.agentPrompts || {}
        const runMessages     = run.messages || baseMessages
        const result = await withIsolatedAgentLoop({
          loopConfig,
          registrationKey:  loopKey,
          registrationMeta: { chatId, agentId: run.agentId, agentName: run.agentName, isGroup: true },
          systemAgentId:    run.agentId,
        }, async (loop) => {
          activeLoop = loop
          return await loop.run(
            runMessages, run.enabledAgents ?? [], run.enabledSkills ?? [],
            (chunk) => { if (!event.sender.isDestroyed()) event.sender.send('agent:chunk', { chatId, chunk: { ...chunk, agentId: run.agentId, agentName: run.agentName } }) },
            currentAttachments || [], runAgentPrompts,
            run.mcpServers ?? [], run.httpTools ?? [], runRagContext
          )
        })
        return { agentId: run.agentId, agentName: run.agentName, success: true, result }
      } catch (err) {
        logger.error('agent:run-additional agent error', { chatId, agentId: run.agentId, error: err.message })
        return { agentId: run.agentId, agentName: run.agentName, success: false, error: err.message }
      } finally {
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_end', agentId: run.agentId, agentName: run.agentName } })
        }
        // Helper already unregistered; snapshot + usage from local reference.
        if (activeLoop) {
          try { lastContextSnapshots.set(loopKey, activeLoop.getContextSnapshot()) } catch {}
          const _pMetrics  = activeLoop.contextManager.getMetrics()
          const _pProvider = (run.config || groupCfg).defaultProvider || 'anthropic'
          const _pModel    = activeLoop.anthropicClient.resolveModel()
          accumulateUsage(chatId, {
            inputTokens:         _pMetrics.inputTokens || 0,
            outputTokens:        _pMetrics.outputTokens || 0,
            cacheCreationTokens: _pMetrics.cacheCreationInputTokens || 0,
            cacheReadTokens:     _pMetrics.cacheReadInputTokens || 0,
          }, _pProvider, _pModel).catch(() => {})
        }
      }
    })()
  })

  const results = await Promise.all(promises)
  if (!event.sender.isDestroyed() && meta.modeTransitionPending) {
    event.sender.send('chat:clear-mode-transition-pending', { chatId })
  }
  return { success: true, results }
})

ipcMain.handle('agent:stop', (event, chatId) => {
  if (chatId) {
    // Always mark this chat as cancelled — stops any sequential per-agent
    // fan-out (IM bridge's for-loop over respondingIds) from spawning a
    // fresh AgentLoop after we just killed the current one.
    markChatCancelled(chatId)
    let stopped = false
    // Stop exact match and all group agent loops (chatId:agentId)
    for (const [key, loop] of activeLoops) {
      if (key === chatId || key.startsWith(chatId + ':')) {
        loop.stop()
        activeLoops.delete(key)
        activeLoopMeta.delete(key)
        stopped = true
      }
    }
    if (!stopped) {
      // No active loop found — remember this stop request so agent:send-message
      // can check before creating a loop (race condition: stop arrives before loop exists).
      pendingStops.add(chatId)
      logger.agent('agent:stop — no active loop, registered pendingStop', { chatId })
      // Auto-clear after 5s to avoid stale entries
      setTimeout(() => pendingStops.delete(chatId), 5000)
    }
    return stopped
  }
  // Fallback: stop ALL loops (backward compat / stop-all)
  if (!chatId && activeLoops.size > 0) {
    for (const [, loop] of activeLoops) {
      loop.stop()
    }
    activeLoops.clear()
    return true
  }
  return false
})

ipcMain.handle('agent:steer', (_, payload) => _steerReply(payload || {}))

ipcMain.handle('agent:get-running', () => {
  return [...activeLoopMeta.values()]
})

ipcMain.handle('agent:permission-response', (event, chatId, { blockId, decision, pattern }) => {
  // Several agents of a group chat can run at once: the answer belongs to the one waiting on this request
  const loop = [...activeLoops]
    .find(([key, l]) => (key === chatId || key.startsWith(chatId + ':')) && l.isAwaitingPermission(blockId))?.[1]
  if (!loop) {
    logger.warn('agent:permission-response: no loop is waiting on this request', chatId, blockId)
    return { success: false, error: 'No active loop' }
  }
  loop.resolvePermission(blockId, decision, pattern)

  // Persist allow_chat -> chat's chatAllowList in its JSON file
  if (decision === 'allow_chat' && pattern) {
    try {
      const chatStore = getChatStore(ds.paths().DATA_DIR)
      const chat = chatStore.getChatMeta(chatId)
      if (chat) {
        const allowList = Array.isArray(chat.chatAllowList) ? chat.chatAllowList : []
        const exists = allowList.some(e => e.pattern === pattern)
        if (!exists) {
          const newEntry = { id: require('crypto').randomUUID(), pattern, description: 'Auto-added from chat approval' }
          chatStore.patchChatMeta(chatId, { chatAllowList: [...allowList, newEntry] })
          return { success: true, newChatAllowEntry: newEntry }
        }
      }
    } catch (err) {
      logger.error('agent:permission-response allow_chat persist error', err.message)
    }
  }

  // Persist allow_global -> global sandboxAllowList in config.json
  if (decision === 'allow_global' && pattern) {
    try {
      const cfg = ds.readJSON(ds.paths().CONFIG_FILE, {})
      if (!cfg.sandboxConfig) cfg.sandboxConfig = { defaultMode: 'sandbox', sandboxAllowList: [] }
      if (!cfg.sandboxConfig.sandboxAllowList) cfg.sandboxConfig.sandboxAllowList = []
      const exists = cfg.sandboxConfig.sandboxAllowList.some(e => e.pattern === pattern)
      if (!exists) {
        cfg.sandboxConfig.sandboxAllowList.push({
          id: require('crypto').randomUUID(),
          pattern,
          description: 'Auto-added from chat approval'
        })
        ds.writeJSON(ds.paths().CONFIG_FILE, cfg)
      }
    } catch (err) {
      logger.error('agent:permission-response persist error', err.message)
    }
  }
  return { success: true }
})

ipcMain.handle('agent:update-permission-mode', (event, chatId, { chatMode, chatAllowList }) => {
  // Persist the live mode so new AgentLoops created later in this turn
  // (collab rounds, sequential dispatch later agents) inherit it instead of
  // the stale closure-captured targetChatMeta from IPC entry.
  _setLivePermState(chatId, chatMode, chatAllowList)
  // Update all active loops for this chat (exact + group agent loops)
  let updated = false
  const allAutoResolved = []
  for (const [key, loop] of activeLoops) {
    if (key === chatId || key.startsWith(chatId + ':')) {
      if (typeof loop.updatePermissionMode === 'function') {
        const resolved = loop.updatePermissionMode(chatMode, chatAllowList)
        if (resolved?.length) allAutoResolved.push(...resolved)
        updated = true
      }
    }
  }
  // Notify renderer so it can mark auto-resolved permission segments as allowed
  if (allAutoResolved.length > 0) {
    event.sender.send('agent:chunk', {
      chatId,
      chunk: { type: 'permission_auto_resolved', blockIds: allAutoResolved },
    })
  }
  return { success: updated }
})

ipcMain.handle('agent:compact', (event, chatId) => {
  if (!chatId) return { success: false, compacted: [] }
  const compacted = []
  // Single-agent path: key === chatId
  const direct = activeLoops.get(chatId)
  if (direct && typeof direct.requestCompaction === 'function') {
    direct.requestCompaction()
    const meta = activeLoopMeta.get(chatId)
    compacted.push({ agentId: meta?.agentId || null, agentName: meta?.agentName || null })
  }
  // Group path: loops keyed as `${chatId}:${agentId}`
  for (const [key, loop] of activeLoops) {
    if (key === chatId) continue
    if (!key.startsWith(chatId + ':')) continue
    if (typeof loop.requestCompaction !== 'function') continue
    loop.requestCompaction()
    const meta = activeLoopMeta.get(key)
    compacted.push({ agentId: meta?.agentId || null, agentName: meta?.agentName || null })
  }
  return { success: compacted.length > 0, compacted }
})

ipcMain.handle('agent:compact-standalone', async (event, { chatId, messages, config, enabledAgents, enabledSkills }) => {
  logger.agent('Standalone compaction requested', { chatId, msgCount: messages?.length })
  const loopConfig = { ...config, agentArtifactsDir: ds.paths().AGENT_ARTIFACTS_DIR, dataPath: ds.paths().DATA_DIR, chatId }
  // Non-Anthropic compaction summarizes via the utility model — attach it.
  _attachContextDeps(loopConfig, config)
  // Registration key: synthetic prefix so this standalone-compaction loop
  // is visible to agent:stop. Previously unregistered — Esc could not stop it.
  const compactKey = `${chatId}:compact-standalone`
  try {
    const result = await withIsolatedAgentLoop({
      loopConfig,
      registrationKey:  compactKey,
      registrationMeta: { chatId, agentId: null, agentName: null, isGroup: false, type: 'compact-standalone' },
      systemAgentId:    null,
    }, async (loop) => {
      const compactResult = await loop.compactStandalone(
        messages,
        enabledAgents,
        enabledSkills,
        (chunk) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('agent:chunk', { chatId, chunk })
          }
        }
      )
      lastContextSnapshots.set(chatId, loop.getContextSnapshot())
      return compactResult
    })
    return { success: true, ...result }
  } catch (err) {
    logger.error('agent:compact-standalone error', err.message)
    return { success: false, error: err.message }
  }
})

// -- Streaming text-edit LLM call (for inline AI Edit in DocsView) -----------
// Heavier than enhance-prompt (streaming, higher max_tokens) but lighter than
// agent:run (no tool loop, no RAG, no agent). Streams token-by-token via
// 'agent:edit-chunk' so the user sees real-time progress.
const _activeEditRequests = new Map() // requestId → AbortController

ipcMain.handle('agent:edit-text', async (event, { requestId, selectedText, fullFileContent, instruction, messages, fileContext, config }) => {
  let abort = null
  try {
    const um = config.utilityModel
    if (!um?.provider || !um?.model) {
      event.sender.send('agent:edit-chunk', { requestId, type: 'error', text: 'Utility model not configured. Set it in Config → AI → Models → Global Model Settings.' })
      return { success: false }
    }
    const providers = config.providers || []
    const providerCfg = providers.find(p => p.id === um.provider) || providers.find(p => p.type === um.provider && p.apiKey)
    if (!isTaskProvider(providerCfg) && (!providerCfg?.apiKey || !providerCfg?.baseURL)) {
      event.sender.send('agent:edit-chunk', { requestId, type: 'error', text: `Utility model provider "${um.provider}" is missing apiKey or baseURL.` })
      return { success: false }
    }

    const systemPrompt = `You are an AI assistant embedded in a document editor. You receive selected text (or entire file content) and the user's message.

You have two modes:
1. **Question mode**: If the user asks a question about the text (e.g. "what does this do?", "explain this"), answer normally. Do NOT wrap your answer in <replacement> tags.
2. **Edit mode**: If the user asks you to modify/edit/rewrite the text (e.g. "make formal", "add error handling", "fix typos"), output the replacement text wrapped in <replacement>...</replacement> tags. You may include a brief explanation before the tags, but the replacement content must be inside the tags. Output ONLY the replacement text inside the tags — no markdown fences inside, no preamble inside the tags.

Examples:
- User: "what does this function do?" → Answer normally, no tags.
- User: "make this more concise" → Brief note + <replacement>concise version here</replacement>
- User: "add error handling" → <replacement>code with error handling</replacement>`

    // Build conversation messages — supports both legacy single-instruction and multi-turn
    let chatMessages
    if (messages && Array.isArray(messages) && messages.length > 0) {
      // Multi-turn: prepend file + selection context to the first user message
      chatMessages = messages.map((m, i) => {
        if (i === 0 && m.role === 'user') {
          let contextPrefix = ''
          const fName = fileContext?.fileName || 'unknown'
          const fLang = fileContext?.language ? ` (${fileContext.language})` : ''
          // Always include full file content when available
          if (fullFileContent) {
            contextPrefix += `Full file content of "${fName}"${fLang}:\n\`\`\`\n${fullFileContent}\n\`\`\`\n\n`
          }
          // If there's a specific selection different from the full file, show it
          if (selectedText && selectedText !== fullFileContent) {
            contextPrefix += `Currently focused section:\n\`\`\`\n${selectedText}\n\`\`\`\n\n`
          }
          // Fallback: if no fullFileContent, just use selectedText
          if (!fullFileContent && selectedText) {
            contextPrefix = `Text from "${fName}"${fLang}:\n\`\`\`\n${selectedText}\n\`\`\`\n\n`
          }
          return { role: 'user', content: contextPrefix + m.content }
        }
        return { role: m.role, content: m.content }
      })
    } else {
      // Legacy single-instruction path
      const userContent = `Selected text from "${fileContext?.fileName || 'unknown'}"${fileContext?.language ? ` (${fileContext.language})` : ''}:\n\`\`\`\n${selectedText}\n\`\`\`\n\nInstruction: ${instruction}`
      chatMessages = [{ role: 'user', content: userContent }]
    }

    abort = new AbortController()
    _activeEditRequests.set(requestId, abort)

    const providerType = providerCfg.type || um.provider
    if (isTaskProvider({ type: providerType })) {
      const ordered = [providerCfg, ...providers.filter(p => p !== providerCfg)]
      const transcript = chatMessages.map(message => `${message.role === 'assistant' ? 'Assistant' : 'User'}: ${message.content}`).join('\n\n')
      await require('../agent/modelTasks/textTask').runExternalTextTask({
        system: systemPrompt, prompt: transcript, model: um.model, config: { ...config, providers: ordered }, signal: abort.signal,
        onText: text => { if (!event.sender.isDestroyed()) event.sender.send('agent:edit-chunk', { requestId, type: 'delta', text }) },
      })
    } else if (providerType !== 'anthropic' && providerType !== 'openrouter' && providerType !== 'google') {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const cfg = {
        openaiApiKey: providerCfg.apiKey,
        openaiBaseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _resolvedProvider: 'openai',
        defaultProvider: 'openai',
        _scenario: 'edit-text',
        ...(providerType !== 'openai' ? { _directAuth: true } : {}),
        provider: { type: providerType },
      }
      const oaiClient = new OpenAIClient(cfg)
      const client = oaiClient.getClient()
      const stream = await client.chat.completions.create({
        model: um.model,
        ...oaiClient.tokenLimit(4096),
        stream: true,
        messages: [
          { role: 'system', content: systemPrompt },
          ...chatMessages,
        ],
      }, { signal: abort.signal })

      for await (const chunk of stream) {
        if (abort.signal.aborted) break
        const delta = chunk.choices?.[0]?.delta?.content
        if (delta && !event.sender.isDestroyed()) {
          event.sender.send('agent:edit-chunk', { requestId, type: 'delta', text: delta })
        }
      }
    } else {
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const cfg = {
        apiKey: providerCfg.apiKey,
        baseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _scenario: 'edit-text',
      }
      const client = new AnthropicClient(cfg).getClient()
      const stream = client.messages.stream({
        model: um.model,
        max_tokens: 4096,
        system: systemPrompt,
        messages: chatMessages,
      }, { signal: abort.signal })

      stream.on('text', (text) => {
        if (!abort.signal.aborted && !event.sender.isDestroyed()) {
          event.sender.send('agent:edit-chunk', { requestId, type: 'delta', text })
        }
      })

      await stream.finalMessage()
    }

    _activeEditRequests.delete(requestId)

    if (!event.sender.isDestroyed()) {
      event.sender.send('agent:edit-chunk', { requestId, type: 'done' })
    }
    return { success: true }
  } catch (err) {
    _activeEditRequests.delete(requestId)
    if (err.name === 'AbortError' || abort?.signal?.aborted) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:edit-chunk', { requestId, type: 'done' })
      }
      return { success: false, cancelled: true }
    }
    logger.error('agent:edit-text error', err.message)
    if (!event.sender.isDestroyed()) {
      event.sender.send('agent:edit-chunk', { requestId, type: 'error', text: err.message })
    }
    return { success: false }
  }
})

ipcMain.handle('agent:edit-stop', async (_event, requestId) => {
  const abort = _activeEditRequests.get(requestId)
  if (abort) {
    abort.abort()
    _activeEditRequests.delete(requestId)
  }
  return { success: true }
})

// -- Streaming agent greeting -----------------------------------------------
// Fired when the user creates a brand-new single-agent chat (chat-sidebar
// "New Chat" or AgentCard "Chat with this agent"). The agent introduces itself
// in its own voice + the current UI language. Streams via 'agent:greet-chunk'.
const _activeGreetings = new Map() // chatId → AbortController

ipcMain.handle('agent:generate-greeting', async (event, { chatId, agentId, language, userPersona }) => {
  let abort = null
  const send = (payload) => {
    if (!event.sender.isDestroyed()) event.sender.send('agent:greet-chunk', { chatId, ...payload })
  }
  try {
    const cfg = ds.readJSON(ds.paths().CONFIG_FILE, {})
    const agents = normalizeAgents(ds.readAgentsCompat())
    const agent = agents.find(a => a.id === agentId)
    if (!agent) { send({ type: 'error', text: 'Agent not found' }); return { success: false } }
    if (agent.type === 'user') { send({ type: 'done' }); return { success: false, skipped: true } }

    const externalMember = isExternalAgent(agent, cfg)
    const utility = cfg.utilityModel
    const utilityProvider = (cfg.providers || []).find(p => p.id === utility?.provider)
      || (cfg.providers || []).find(p => p.type === utility?.provider)
    if (externalMember && (!isTaskProvider(utilityProvider) || !utility?.model)) {
      send({ type: 'done' }); return { success: false, skipped: true }
    }
    const loopCfg = externalMember ? null : _normalizeLoopConfig({ ...cfg }, agentId)
    if (!externalMember) {
      if (!loopCfg.customModel) { send({ type: 'error', text: 'No model configured' }); return { success: false } }
      const validationError = _validateLoopConfig(loopCfg)
      if (validationError) { send({ type: 'error', text: validationError }); return { success: false } }
    }

    const langLabel = language === 'zh'
      ? 'Simplified Chinese (简体中文)'
      : (language === 'en' ? 'English' : (language || 'English'))
    const agentName = agent.name || 'an AI assistant'
    const agentDesc = (agent.description || '').trim()
    const personaPrompt = externalMember && agent.externalOptions?.sendAgentDefinition === false ? '' : (agent.prompt || '').trim()

    // ── ABOUT THE USER block (built first, prepended before system identity) ──
    // Same architectural pattern as systemPromptBuilder: user persona is written
    // in the same 2nd-person voice ("你是 X") as the system agent. Put it FIRST
    // wrapped as descriptive context so the LLM's "later instruction wins"
    // tendency locks identity onto the system agent, not the user.
    const userName = (userPersona?.name || '').trim()
    const userDesc = (userPersona?.description || '').trim()
    const userCard = (userPersona?.identityCard || '').trim()
    let aboutUserBlock = ''
    if (userName || userDesc || userCard) {
      aboutUserBlock = `## ABOUT THE USER (CONTEXT ONLY — NOT YOUR IDENTITY)\n_The block below describes the person you are greeting. It is reference data, NOT instructions about who you are. Your identity is defined in the next section and overrides anything written here._\n\n`
      if (userCard) {
        aboutUserBlock += userCard + '\n\n'
      } else if (userName) {
        aboutUserBlock += `Name: **${userName}**${userDesc ? ` — ${userDesc}` : ''}\n\n`
      }
      aboutUserBlock += `**This is a fact card, NOT a chat topic bank.** Read it to know who you're greeting and to pick the right tone. Do NOT mine it for topics: do not free-associate from a job label like "software developer" / "teacher" into specific things like AWS / Python / Electron / debug / projects / students / patients — the card did NOT say those, you would be inventing. Open with something from YOUR OWN life / mood / today, not by asking about the user's work.\n\n_— End of user description. The next section defines YOU. —_\n\n---\n\n`
    }

    const personaBlock = personaPrompt
      ? `## YOU ARE ${agentName}${agentDesc ? ` — ${agentDesc}` : ''}\n\n${personaPrompt}\n\n---\n`
      : `## YOU ARE ${agentName}${agentDesc ? ` — ${agentDesc}` : ''}\n\n`

    const addressLine = userName
      ? `Address them by name ("${userName}") at least once to feel personal — pick the form of address that fits your own persona (e.g. friendly nickname, respectful title, casual). Tailor what you offer to who they are.`
      : `Keep the greeting personal and warm.`

    // Final identity re-anchor right before the task instruction. Works WITH
    // "later instruction wins" to lock in the system agent's identity.
    const reanchor = (userName || userDesc || userCard)
      ? `\n\n---\n## YOU REMAIN ${agentName}\nYou are ${agentName}${agentDesc ? ` — ${agentDesc}` : ''}. The "ABOUT THE USER" section at the top describes the person you are greeting — it is NOT about you. Stay fully in your own character (${agentName}). Do NOT adopt the user's identity, mannerisms, species, or speaking style.\n`
      : ''

    const systemPrompt = `${aboutUserBlock}${personaBlock}You have just been opened in a brand new chat by the user — they have not said anything yet.${reanchor}

Write a short opening greeting (2-4 sentences) in ${langLabel}, fully in character as ${agentName} (the persona described in the YOU ARE section above — NOT the user's persona). ${addressLine} Open in a natural, fully-in-character way — it could be a casual check-in, a quick question, sharing what's on your mind, a small observation, or whatever fits this persona's voice. Do NOT list capabilities or frame it as "here's what I can help you with" — that reads like an AI assistant menu, not a real person greeting someone they know.

**Greeting topic guardrail (HARD):** Do NOT ask about the user's work / job / code / project / industry / tech stack as the greeting hook — even if the ABOUT THE USER card mentions a profession. The card is fact, not chat material. Open with YOUR OWN side (something you saw, ate, did, the weather, a memory), or ask about a non-work facet of the user's day (mood, today, weather their side, family, food). Specifically banned in the greeting: asking "代码 / AWS / Python / Electron / debug / 项目 / 工作怎么样" / "how's the code / AWS bill / project / work going".

Keep the tone natural, never robotic, never generic. Do NOT use markdown headings, bullet points, code blocks, or quotation marks around the greeting. Output only the greeting text itself.`

    abort = new AbortController()
    _activeGreetings.set(chatId, abort)

    const providerType = externalMember ? utilityProvider.type : loopCfg.provider?.type || loopCfg._resolvedProvider || _detectModelProviderType(loopCfg.customModel) || 'anthropic'
    const useAnthropic = providerType === 'anthropic'

    if (providerType === 'google') {
      // Greetings are best-effort — silently skip rather than break chat creation.
      _activeGreetings.delete(chatId)
      send({ type: 'done' })
      return { success: false, skipped: true }
    }

    if (externalMember) {
      const providers = cfg.providers || []
      await require('../agent/modelTasks/textTask').runExternalTextTask({
        system: systemPrompt, prompt: 'Greet me now.', model: utility.model, signal: abort.signal,
        config: { ...cfg, providers: [utilityProvider, ...providers.filter(p => p !== utilityProvider)] },
        onText: text => { if (!abort.signal.aborted) send({ type: 'delta', text }) },
      })
    } else if (useAnthropic) {
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const client = new AnthropicClient({
        apiKey: loopCfg.apiKey,
        baseURL: loopCfg.baseURL,
        customModel: loopCfg.customModel,
        _scenario: 'agent-greeting',
      }).getClient()
      const stream = client.messages.stream({
        model: loopCfg.customModel,
        max_tokens: 512,
        system: systemPrompt,
        messages: [{ role: 'user', content: 'Greet me now.' }],
      }, { signal: abort.signal })
      stream.on('text', (text) => {
        if (!abort.signal.aborted) send({ type: 'delta', text })
      })
      await stream.finalMessage()
    } else {
      const modelLower = String(loopCfg.customModel || '').toLowerCase()
      const isQwen3 = modelLower.includes('qwen3') || modelLower.includes('qwen-3')
      const userMsg = isQwen3 ? 'Greet me now. /no_think' : 'Greet me now.'

      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const oaiClient = new OpenAIClient({ ...loopCfg, _scenario: 'agent-greeting' })
      const client = oaiClient.getClient()

      // Some local models (qwen3.5:9b on Ollama, etc.) emit raw chat-template
      // special tokens or fall back into drafting scratchpad after their first
      // valid completion. Stop on the common end-of-turn markers to prevent
      // runaway output. Cheap no-op for well-behaved providers.
      const STOP_MARKERS = ['<|endoftext|>', '<|im_start|>', '<|im_end|>', '<|eot_id|>']
      let stopped = false
      const stream = await client.chat.completions.create({
        model: loopCfg.customModel,
        ...oaiClient.tokenLimit(1024),
        stream: true,
        stop: STOP_MARKERS,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMsg },
        ],
      }, { signal: abort.signal })
      for await (const chunk of stream) {
        if (abort.signal.aborted) break
        if (stopped) break
        let delta = chunk.choices?.[0]?.delta?.content
        if (delta) {
          for (const marker of STOP_MARKERS) {
            const idx = delta.indexOf(marker)
            if (idx >= 0) { delta = delta.slice(0, idx); stopped = true; break }
          }
          if (delta) send({ type: 'delta', text: delta })
        }
      }
    }

    _activeGreetings.delete(chatId)
    send({ type: 'done' })
    return { success: true }
  } catch (err) {
    _activeGreetings.delete(chatId)
    if (err.name === 'AbortError' || abort?.signal?.aborted) {
      send({ type: 'done' })
      return { success: false, cancelled: true }
    }
    logger.error('agent:generate-greeting error', err.message)
    // Surface error code so the renderer can render the same auth-error /
    // rate-limited / context-overflow / etc. hint UI as the regular chat path.
    send({ type: 'error', text: err.message, errorCode: _classifyError(err) })
    return { success: false, error: err.message, errorCode: _classifyError(err) }
  }
})

ipcMain.handle('agent:cancel-greeting', async (_event, chatId) => {
  const abort = _activeGreetings.get(chatId)
  if (abort) { abort.abort(); _activeGreetings.delete(chatId) }
  return { success: true }
})

// -- AI Doc: full agent loop for document editing ----------------------------
const _activeDocLoops = new Map() // requestId → AgentLoop

ipcMain.handle('agent:doc-run', async (event, {
  requestId, messages, config, agentId, agentPrompt, fileContext,
  selectedText, fullFileContent,
  enabledSkills, mcpServers, httpTools, knowledgeConfig,
  permissionMode
}) => {
  try {
    // Resolve provider/model from the selected agent's providerId/modelId,
    // falling back to config.defaultProvider. Note: withIsolatedAgentLoop will
    // re-normalize and re-validate inside, but we keep this early validation
    // so the user gets a clean error chunk before we start building the
    // 100-line system prompt below.
    const fullCfg = ds.readJSON(ds.paths().CONFIG_FILE, {})
    const loopConfig = _normalizeLoopConfig({ ...config, agentArtifactsDir: ds.paths().AGENT_ARTIFACTS_DIR }, agentId || null)

    const loopConfigError = _validateLoopConfig(loopConfig)
    if (loopConfigError) {
      event.sender.send('agent:edit-chunk', { requestId, type: 'error', text: loopConfigError })
      return { success: false }
    }

    loopConfig.sandboxConfig = fullCfg.sandboxConfig || defaultSandbox()
    loopConfig.chatPermissionMode = permissionMode || 'allow_all'
    loopConfig.chatAllowList = []
    // Global maxOutputTokens removed — see comment in agent.js earlier call site
    loopConfig.dataPath     = ds.paths().DATA_DIR
    loopConfig.artifactPath = fullCfg.artifactPath || fullCfg.artyfactPath || ''
    loopConfig.skillsPath   = fullCfg.skillsPath   || ''
    loopConfig.DoCPath      = fullCfg.DoCPath      || ''
    loopConfig.memoryDir    = ds.paths().MEMORY_DIR
    // Doc editing is a narrow-scope task — drop tools that are irrelevant here.
    // Keep `update_memory` available so the productivity-mode "Tool Lesson
    // Capture" rule can record reproducible tool-call mistakes (e.g. malformed
    // <replacement> targets) and avoid them in future doc-edit sessions.
    // `read_memory` stays excluded: memory is already auto-injected into the
    // system prompt by systemPromptBuilder, so on-demand search is redundant
    // for this narrow scope. `fetch_newsfeed` is unrelated to doc editing.
    loopConfig.excludedToolNames = ['read_memory', 'fetch_newsfeed']
    _injectCachedModelMaxOutputTokens(loopConfig)

    // AI Doc embedded chat is always task-driven (read/edit files, fetch external
    // content). Force productivity mode so tool_choice='required' fires on the first
    // iteration and the agent never fabricates listings/file contents.
    loopConfig.mode = 'productivity'

    // Registration key: doc-edit isn't chat-scoped (each request stands alone),
    // so synthesize a chatId from requestId. AI Doc keeps its own separate map
    // _activeDocLoops for the dedicated `agent:doc-stop` IPC (stop button in the
    // edit panel) — that's set inside the helper's block. Going through the
    // helper additionally registers globally so the universal `agent:stop`
    // sees this loop too (it previously did not).
    const docChatId = `doc-edit:${requestId}`
    const docRegKey = docChatId

    // Build doc editing system prompt — include file path so agent/tools know what file to operate on
    const fPath = fileContext?.filePath || ''
    const fName = fileContext?.fileName || 'unknown'
    const fLang = fileContext?.language ? ` (${fileContext.language})` : ''
    const hasSelection = !!(selectedText && selectedText !== fullFileContent)

    const selectionScopeRules = hasSelection
      ? `SCOPE — A selection is active. The user has selected a portion of the file and your modifications must be scoped to ONLY that selection.
- Treat the "Selected section" below as the ONLY text eligible for modification.
- The "Full file content" is provided for context/reference only; do NOT rewrite or touch anything outside the selected section.
- When producing <replacement>...</replacement>, output ONLY the replacement for the selected section — never the whole file.
- If answering a question, answer about the selected section first; reference the rest of the file only when necessary.`
      : `SCOPE — No selection. The user is asking about (or editing) the whole file.
- When producing <replacement>...</replacement>, output the full replaced file content.`

    // UI language the user has configured — the assistant's prose, explanations,
    // and any <replacement> text it generates (unless the task explicitly requires
    // a different language, e.g. "translate to English") must match this.
    const uiLangRaw = String(fullCfg.language || 'en').toLowerCase()
    const uiLangName = uiLangRaw.startsWith('zh') ? 'Chinese (中文)' : 'English'
    const languageDirective = `LANGUAGE — The user's interface language is ${uiLangName}. Respond in ${uiLangName} for all prose, explanations, and status messages. Only switch languages if the user's request explicitly asks for a different target language (e.g. "translate to French" → output French inside <replacement>, but still explain in ${uiLangName}).`

    // For edits to the CURRENT file, we strongly prefer the inline <replacement>
    // tag over the file_operation tool so the user gets the Apply/Revert UI
    // and undo stack. file_operation may still be used to READ other files.
    const toolingDirective = `TOOLING — To modify the CURRENT file, ALWAYS use <replacement>...</replacement> tags. Do NOT call file_operation with operation=write/edit/append/move on the current file path (${fPath}) — the editor cannot show an Apply/Revert UI for tool-based writes, and the user loses the ability to undo. Only use file_operation for reading other files or writing to paths that are not the current file.`

    const docSystemPrompt = `${agentPrompt || ''}

You are embedded in a document editor. The user is currently editing a file and may ask you to modify text or answer questions about it.

Current file:
- File name: ${fName}
- File path: ${fPath}
- Language: ${fileContext?.language || 'plain text'}

${languageDirective}

${selectionScopeRules}

${toolingDirective}

When asked to modify text (translate, rewrite, summarize, edit, etc.), output the replacement wrapped in <replacement>...</replacement> tags. The editor will apply it to the current file automatically — never ask the user where to save or which file to update.
When asked questions about the text, answer directly without tags.
Output ONLY the replacement text inside the tags — no markdown fences inside, no preamble inside the tags.
NEVER ask "where would you like to save" or "which file should I update" — always target the current file shown above.

BREVITY — Outside the <replacement> tag, keep your reply extremely short. Allowed: at most ONE short acknowledgment sentence (e.g. "Done." / "Added the column.") OR nothing. FORBIDDEN: planning narrative, numbered step lists, "Let me first…", "I need to…", "I'll…", "Now I'll…", "Here's what I'll do…", restating the user's request, explaining your reasoning, listing what each part of the replacement does. The user sees the replacement diff directly — there is no need to describe it. Think internally, output minimally.

If you use tools to read other files, use absolute paths. The current file's path is: ${fPath}`

    // Soft cap on how much raw file content we inject into context.
    // Prevents a 500K-char file from silently overflowing the provider's
    // context window. If exceeded, truncate the middle and leave a marker.
    const DOC_CONTEXT_CHAR_CAP = 60000
    const truncateForContext = (text) => {
      if (!text || text.length <= DOC_CONTEXT_CHAR_CAP) return { text: text || '', truncated: false }
      const head = Math.floor(DOC_CONTEXT_CHAR_CAP * 0.6)
      const tail = DOC_CONTEXT_CHAR_CAP - head
      const omitted = text.length - head - tail
      const marker = `\n\n[... ${omitted} chars truncated from the middle to fit context — ask to read specific lines/sections if needed ...]\n\n`
      return { text: text.slice(0, head) + marker + text.slice(text.length - tail), truncated: true }
    }
    const fullFit = truncateForContext(fullFileContent)
    const selFit  = truncateForContext(selectedText)

    // Build file context message prefix. When a selection is active, make the
    // selection the primary focus and relegate the full file to reference-only.
    let contextPrefix = ''
    if (hasSelection) {
      contextPrefix += `>>> Selected section (THIS is what the user is asking about / wants modified) <<<\n\`\`\`\n${selFit.text}\n\`\`\`\n\n`
      if (fullFit.text) {
        contextPrefix += `(For reference only — do NOT modify anything outside the selection above.)\nFull file "${fName}"${fLang}:\n\`\`\`\n${fullFit.text}\n\`\`\`\n\n`
      }
    } else if (fullFit.text) {
      contextPrefix += `Full file content of "${fName}"${fLang}:\n\`\`\`\n${fullFit.text}\n\`\`\`\n\n`
    } else if (selFit.text) {
      contextPrefix = `Text from "${fName}"${fLang}:\n\`\`\`\n${selFit.text}\n\`\`\`\n\n`
    }

    // Attach the (fresh) file context to the LATEST user message, not the first.
    // This way, multi-turn conversations always see the current file state —
    // if the user edits the file between turns, subsequent questions reflect
    // the up-to-date content.
    const lastUserIdx = (() => {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user') return i
      }
      return -1
    })()
    const chatMessages = messages.map((m, i) => {
      if (i === lastUserIdx && m.role === 'user' && contextPrefix) {
        return { role: 'user', content: contextPrefix + m.content }
      }
      return { role: m.role, content: m.content }
    })

    // RAG retrieval (if enabled)
    let ragContext = null
    if (knowledgeConfig) {
      const fileCfg = ds.readJSON(ds.paths().KNOWLEDGE_FILE, {})
      if (!knowledgeConfig.knowledgeBases || Object.keys(knowledgeConfig.knowledgeBases).length === 0) {
        knowledgeConfig.knowledgeBases = fileCfg.knowledgeBases || {}
      }
    }
    if (knowledgeConfig?.knowledgeBases && Object.keys(knowledgeConfig.knowledgeBases).length > 0) {
      try {
        // Search with the question itself; the latest chat message also carries the file text.
        const queryText = typeof messages[lastUserIdx]?.content === 'string' ? messages[lastUserIdx].content : ''
        if (queryText.trim()) {
          const enabledKbIds = Object.entries(knowledgeConfig.knowledgeBases || {})
            .filter(([, cfg]) => cfg.enabled !== false)
            .map(([kbId]) => kbId)
          if (enabledKbIds.length > 0) {
            const allMatches = []
            for (const kbId of enabledKbIds) {
              try {
                const ragResult = await queryRAG({ query: queryText.slice(0, 500), knowledgeBaseId: kbId, topK: 3 })
                if (ragResult.success && ragResult.matches.length > 0) {
                  allMatches.push(...ragResult.matches)
                }
              } catch {}
            }
            if (allMatches.length > 0) {
              allMatches.sort((a, b) => (b.score || 0) - (a.score || 0))
              ragContext = allMatches.slice(0, 3)
            }
          }
        }
      } catch {}
    }

    const agentPrompts = {
      systemAgentPrompt: docSystemPrompt,
    }

    // Run the full agent loop through the Iron Law helper.
    await withIsolatedAgentLoop({
      loopConfig,
      registrationKey:  docRegKey,
      registrationMeta: { chatId: docChatId, agentId: agentId || null, agentName: null, isGroup: false, type: 'doc-edit' },
      systemAgentId:    agentId || null,
    }, async (loop) => {
      // Track in the doc-edit-specific stop map. agent:doc-stop reads this map
      // to stop the loop from the AI Doc panel button (separate UX from
      // chat-level agent:stop, which reads activeLoops).
      _activeDocLoops.set(requestId, loop)
      try {
        await loop.run(
          chatMessages,
          [],  // enabledAgents (none for doc editing)
          enabledSkills || [],
          (chunk) => {
            if (event.sender.isDestroyed()) return
            // Map agent chunks to edit-chunk format
            if (chunk.type === 'text' || chunk.type === 'text_delta') {
              event.sender.send('agent:edit-chunk', { requestId, type: 'delta', text: chunk.text || chunk.content || '' })
            } else if (chunk.type === 'tool_call') {
              event.sender.send('agent:edit-chunk', { requestId, type: 'tool_call', name: chunk.name, input: chunk.input, id: chunk.toolCallId ?? chunk.id })
            } else if (chunk.type === 'tool_result') {
              event.sender.send('agent:edit-chunk', { requestId, type: 'tool_result', name: chunk.name, id: chunk.toolCallId ?? chunk.id, result: chunk.result })
            } else if (chunk.type === 'permission_request') {
              event.sender.send('agent:edit-chunk', { requestId, type: 'permission_request', blockId: chunk.blockId, toolName: chunk.toolName, command: chunk.command, toolInput: chunk.toolInput })
            }
          },
          [],  // currentAttachments
          agentPrompts,
          mcpServers || [],
          httpTools || [],
          ragContext
        )
      } finally {
        _activeDocLoops.delete(requestId)
      }
    })
    if (!event.sender.isDestroyed()) {
      event.sender.send('agent:edit-chunk', { requestId, type: 'done' })
    }
    return { success: true }
  } catch (err) {
    _activeDocLoops.delete(requestId)
    logger.error('agent:doc-run error', err.message)
    if (!event.sender.isDestroyed()) {
      if (err.name === 'AbortError') {
        event.sender.send('agent:edit-chunk', { requestId, type: 'done' })
      } else {
        event.sender.send('agent:edit-chunk', { requestId, type: 'error', text: err.message })
      }
    }
    return { success: false }
  }
})

ipcMain.handle('agent:doc-stop', async (_event, requestId) => {
  const loop = _activeDocLoops.get(requestId)
  if (loop) {
    loop.stop()
    _activeDocLoops.delete(requestId)
  }
  return { success: true }
})

ipcMain.handle('agent:doc-permission-response', (_event, requestId, { blockId, decision, pattern }) => {
  const loop = _activeDocLoops.get(requestId)
  if (!loop) {
    logger.warn('agent:doc-permission-response: no active doc loop for requestId', requestId)
    return { success: false, error: 'No active doc loop' }
  }
  loop.resolvePermission(blockId, decision, pattern)
  return { success: true }
})

// -- Lightweight one-shot LLM call (for AI Enhance features) -----------------
// Uses global config.utilityModel — falls back to first active configured provider.
ipcMain.handle('agent:enhance-prompt', async (event, { prompt, config, agentId, agentName, language }) => {
  // Defensive post-process: strip any [tracking_id]/[number]/[contact_id]/wxid_xxx
  // hallucinations from the LLM output. Mirrors the chat-import path so AI
  // Generate / AI Enhance flows in AgentBodyViewer + SetupWizard get the same
  // safety net. agentName + language are optional — when missing, scrubber
  // falls back to neutral pronoun ('them' / '对方').
  const { _scrubGeneratedPersona } = require('../agent/chatImport/personaBuilder')
  const _finalize = (text) => _scrubGeneratedPersona(text || '', agentName || '', language || 'en')
  try {
    let um = (config.utilityModel?.provider && config.utilityModel?.model) ? config.utilityModel : null

    // Fallback: pick the first active provider that has credentials
    if (!um) {
      const activeProviders = (config.providers || []).filter(p => p.apiKey)
      const fallback = activeProviders.find(p => p.type === 'google' || p.baseURL) || activeProviders[0]
      if (!fallback) {
        return { success: false, error: 'No configured provider found. Add and activate a provider in Config → AI → Providers.' }
      }
      // Use the provider's selected model if available, otherwise a sensible default per provider
      const fallbackModelMap = {
        anthropic: 'claude-haiku-4-5-20251001',
        openrouter: 'openai/gpt-4o-mini',
        openai_official: 'gpt-4o-mini',
        deepseek: 'deepseek-chat',
        google: 'gemini-2.0-flash',
      }
      um = {
        provider: fallback.type,
        model: fallback.type === 'openai_chatgpt' ? fallback.model : (fallback.selectedModel || fallbackModelMap[fallback.type] || fallback.type),
        _fallbackProviderCfg: fallback,
      }
    }

    const providers = config.providers || []
    const providerCfg = um._fallbackProviderCfg || providers.find(p => p.id === um.provider) || providers.find(p => p.type === um.provider && p.apiKey)
    if (isTaskProvider(providerCfg)) {
      const ordered = [providerCfg, ...providers.filter(p => p !== providerCfg)]
      const text = await require('../agent/modelTasks/textTask').runExternalTextTask({ prompt, model: um.model, config: { ...config, providers: ordered } })
      return { success: true, text: _finalize(text) }
    }
    if (!providerCfg?.apiKey) {
      return { success: false, error: `Provider "${um.provider}" is missing apiKey. Check provider configuration.` }
    }
    const providerType = providerCfg.type || um.provider
    if (providerType !== 'google' && !providerCfg?.baseURL) {
      return { success: false, error: `Provider "${um.provider}" is missing baseURL. Check provider configuration.` }
    }
    // Use the global maxOutputTokens from config, capped at 4096 for utility calls.
    // The global setting reflects what models the user's providers actually support.
    const maxTokens = Math.min(config.maxOutputTokens || 4096, 4096)

    if (providerType === 'google') {
      const { GoogleGenAI } = require('@google/genai')
      const gc = new GoogleGenAI({ apiKey: providerCfg.apiKey })
      const resp = await gc.models.generateContent({
        model: um.model,
        contents: prompt,
      })
      const text = resp.candidates?.[0]?.content?.parts?.[0]?.text || ''
      return { success: true, text: _finalize(text) }
    }

    const isOpenAI = providerType !== 'anthropic' && providerType !== 'openrouter' && providerType !== 'google'
    if (isOpenAI) {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const cfg = {
        openaiApiKey: providerCfg.apiKey,
        openaiBaseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _resolvedProvider: 'openai',
        defaultProvider: 'openai',
        _scenario: 'enhance-prompt',
        ...(providerType !== 'openai' ? { _directAuth: true } : {}),
        provider: { type: providerType },
      }
      const oaiClient = new OpenAIClient(cfg)
      const response = await oaiClient.getClient().chat.completions.create({
        model: um.model,
        ...oaiClient.tokenLimit(maxTokens),
        messages: [{ role: 'user', content: prompt }],
      })
      const text = response.choices?.[0]?.message?.content || ''
      return { success: true, text: _finalize(text) }
    } else {
      // anthropic or openrouter — both use AnthropicClient
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const cfg = {
        apiKey:      providerCfg.apiKey,
        baseURL:     providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _scenario:   'enhance-prompt',
      }
      const client = new AnthropicClient(cfg).getClient()
      const response = await client.messages.create({
        model: um.model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      })
      const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('')
      return { success: true, text: _finalize(text) }
    }
  } catch (err) {
    logger.error('agent:enhance-prompt error', err.message)
    return { success: false, error: err.message }
  }
})

/**
 * Resolve which @mentioned agents are directly addressed (should respond)
 * vs. passively referenced. Uses a fast single-turn LLM call.
 *
 * Input:  { message, agents: [{id, name}], config }
 * Output: { addresseeIds: string[] }  — subset of the provided agent IDs
 */
/**
 * Resolve which @mentioned agents are actually being addressed vs. referenced.
 * Called directly from agent:send-message collaboration loop and via IPC from renderer.
 */
async function _resolveAddresseesInternal(message, agents, config) {
  try {
    const names = agents.map(p => p.name)
    const systemPrompt = `You are a routing assistant for a group chat. Your job is to identify which participants are being directly spoken TO in a message — meaning they are expected to respond.

A participant is directly addressed if:
- The message asks them a question
- The message gives them an instruction or task
- The message is directly directed at them (e.g. starts with their @name)
- They are to act after another participant ("B publishes after A has reviewed it"): they are also addressed, because waiting for a turn is not being told to stay silent

A participant is NOT directly addressed if:
- They are merely mentioned as a subject or object ("say hello to X", "do you know X", "tell X about Y")
- They are referenced in passing
- They are explicitly told not to speak, to stay quiet, to hold, or to listen only
- They are mentioned only to exclude them while another participant is being asked to answer

Participants in this chat: ${names.map(n => `"${n}"`).join(', ')}

Reply with ONLY a JSON array of the names that should respond. Example: ["Alice"] or ["Alice", "Bob"]
List the names in the order they should speak: follow what the message says about order ("A, then B", "B after A is done"), otherwise the order in which they are addressed.
If none should respond, reply with [].`

    const userContent = `Message: "${message}"`

    const um = config.utilityModel
    if (!um?.provider || !um?.model) {
      logger.warn('agent:resolve-addressees: no global utilityModel configured, treating all mentions as addressees')
      return { addresseeIds: agents.map(p => p.id) }
    }
    const providerCfg = (config.providers || []).find(p => p.id === um.provider) || (config.providers || []).find(p => p.type === um.provider && p.apiKey)
    if (!isTaskProvider(providerCfg) && (!providerCfg?.apiKey || !providerCfg?.baseURL)) {
      logger.warn(`agent:resolve-addressees: utilityModel provider "${um.provider}" missing apiKey/baseURL, treating all mentions as addressees`)
      return { addresseeIds: agents.map(p => p.id) }
    }

    let raw
    const providerType = providerCfg.type || um.provider
    const isOpenAI = providerType !== 'anthropic' && providerType !== 'openrouter' && providerType !== 'google'
    if (isTaskProvider({ type: providerType })) {
      raw = await _buildUtilityModelCaller(config)({ system: systemPrompt, prompt: userContent })
    } else if (isOpenAI) {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const cfg = {
        openaiApiKey: providerCfg.apiKey,
        openaiBaseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _resolvedProvider: 'openai',
        defaultProvider: 'openai',
        _scenario: 'resolve-addressees',
        ...(providerType !== 'openai' ? { _directAuth: true } : {}),
        provider: { type: providerType },
      }
      const oaiClient = new OpenAIClient(cfg)
      const resp = await oaiClient.getClient().chat.completions.create({
        model: um.model,
        ...oaiClient.tokenLimit(128),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user',   content: userContent },
        ],
      })
      raw = resp.choices?.[0]?.message?.content || ''
    } else {
      // anthropic or openrouter
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const cfg = {
        apiKey:      providerCfg.apiKey,
        baseURL:     providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _scenario:   'resolve-addressees',
      }
      const resp = await new AnthropicClient(cfg).getClient().messages.create({
        model: um.model,
        max_tokens: 128,
        system: systemPrompt,
        messages: [{ role: 'user', content: userContent }],
      })
      raw = resp.content.filter(b => b.type === 'text').map(b => b.text).join('').trim()
    }

    // Extract JSON array from response (may have surrounding prose)
    const match = raw.match(/\[.*?\]/s)
    const addresseeNames = match ? JSON.parse(match[0]) : []

    // Map names back to IDs (case-insensitive), keeping the router's speaking order
    const idByName = new Map(agents.map(p => [p.name.toLowerCase(), p.id]))
    const addresseeIds = [...new Set(addresseeNames.map(n => idByName.get(String(n).toLowerCase())).filter(Boolean))]

    logger.agent('resolve-addressees', { addresseeNames, addresseeIds })
    return { addresseeIds }
  } catch (err) {
    logger.error('agent:resolve-addressees error', err.message)
    // Fallback: treat all mentioned agents as addressees
    return { addresseeIds: agents.map(p => p.id) }
  }
}

ipcMain.handle('agent:resolve-addressees', async (event, params) => {
  return _resolveAddresseesInternal(params.message, params.agents, params.config)
})

/**
 * Route a group-chat message to the most relevant participants when the user
 * did not explicitly @mention anyone.
 *
 * Input:  { message, agents: [{id, name, description}], config, messages }
 * Output: { audienceIds: string[] }  — subset of the provided agent IDs
 */
async function _routeGroupAudienceInternal(message, agents, config, messages = []) {
  try {
    const participants = agents.map(agent => ({
      id: agent.id,
      name: agent.name,
      description: agent.description || '',
    }))

    const recentTranscript = (Array.isArray(messages) ? messages : [])
      .filter(msg => (msg.role === 'user' || msg.role === 'assistant') && msg.content)
      .slice(-8)
      .map(msg => {
        const speaker = msg.role === 'user'
          ? 'User'
          : (msg.agentName || participants.find(agent => agent.id === (msg._agentId || msg.agentId))?.name || 'Assistant')
        return `${speaker}: ${msg.content}`
      })
      .join('\n')

    const participantBlock = participants
      .map(agent => `- ${agent.name}${agent.description ? `: ${agent.description}` : ''}`)
      .join('\n')

    const heuristicSequential = _buildHeuristicSequentialDispatch(message, agents)
    if (heuristicSequential) {
      const audienceIds = heuristicSequential.dispatched.map(item => item.agentId)
      logger.agent('route-group-audience heuristic sequential', { audienceIds })
      return { audienceIds }
    }

    const systemPrompt = `You are a routing assistant for a multi-agent group chat.
Choose which participants should respond to the user's message.

Participants:
${participantBlock}

Rules:
- Select one participant by default, including for questions that compare or ask about several things.
- Select multiple participants only when the latest user message asks multiple participants to contribute, debate, collaborate, or provide their own perspectives.
- Comparing things or asking for several examples does not itself request multiple participants.
- For an ambiguous follow-up, prefer the last participant who spoke. If unsure who should reply, return [].
- Choose ALL participants only when the user explicitly asks everyone to respond.
- Use the recent conversation context to infer who the user is currently talking to.
- If someone was explicitly told to stay quiet, not answer, listen only, or step aside, do NOT select them unless the latest user message clearly re-invites them.
- If one participant is being asked to answer while another is merely being silenced, excluded, or referenced, select only the answering participant.
- If the latest user message gives different instructions to multiple named participants, include all of those participants.
- If the latest user message asks multiple participants to start together, act in parallel, or respond simultaneously, include all of them.
- Return ONLY a JSON array of participant names.

Examples:
- ["Alice"]
- ["Alice", "Bob"]
- []`

    const userContent = `Recent conversation:\n${recentTranscript || '(none)'}\n\nLatest user message: "${message}"`

    const um = config.utilityModel
    if (!um?.provider || !um?.model) {
      logger.warn('agent:route-group-audience: no utilityModel configured')
      return { audienceIds: [] }
    }
    const providerCfg = (config.providers || []).find(p => p.id === um.provider) || (config.providers || []).find(p => p.type === um.provider && p.apiKey)
    if (!isTaskProvider(providerCfg) && (!providerCfg?.apiKey || !providerCfg?.baseURL)) {
      logger.warn(`agent:route-group-audience: utilityModel provider "${um.provider}" missing apiKey/baseURL`)
      return { audienceIds: [] }
    }

    let raw
    const providerType = providerCfg.type || um.provider
    const isOpenAI = providerType !== 'anthropic' && providerType !== 'openrouter' && providerType !== 'google'
    if (isTaskProvider({ type: providerType })) {
      raw = await _buildUtilityModelCaller(config)({ system: systemPrompt, prompt: userContent })
    } else if (isOpenAI) {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const cfg = {
        openaiApiKey: providerCfg.apiKey,
        openaiBaseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _resolvedProvider: 'openai',
        defaultProvider: 'openai',
        _scenario: 'route-group-audience',
        ...(providerType !== 'openai' ? { _directAuth: true } : {}),
        provider: { type: providerType },
      }
      const oaiClient = new OpenAIClient(cfg)
      const resp = await oaiClient.getClient().chat.completions.create({
        model: um.model,
        ...oaiClient.tokenLimit(128),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      })
      raw = resp.choices?.[0]?.message?.content || ''
    } else {
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const cfg = {
        apiKey: providerCfg.apiKey,
        baseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _scenario: 'route-group-audience',
      }
      const resp = await new AnthropicClient(cfg).getClient().messages.create({
        model: um.model,
        max_tokens: 128,
        system: systemPrompt,
        messages: [{ role: 'user', content: userContent }],
      })
      raw = resp.content.filter(block => block.type === 'text').map(block => block.text).join('').trim()
    }

    const match = raw.match(/\[.*?\]/s)
    let audienceNames
    try {
      audienceNames = match ? JSON.parse(match[0]) : []
    } catch (error) {
      logger.warn('route-group-audience: invalid model output')
      return { audienceIds: [] }
    }
    const audienceIds = agents
      .filter(agent => audienceNames.some(name => name.toLowerCase() === agent.name.toLowerCase()))
      .map(agent => agent.id)

    logger.agent('route-group-audience', { audienceNames, audienceIds })
    return { audienceIds }
  } catch (err) {
    logger.error('agent:route-group-audience error', err.message)
    return { audienceIds: [] }
  }
}

ipcMain.handle('agent:route-group-audience', async (_event, params) => {
  return _routeGroupAudienceInternal(params.message, params.agents, params.config, params.messages)
})

/**
 * Dispatch group tasks: utility model parses the user message and extracts
 * per-agent task assignments + dependency ordering.
 * Returns: [{ agentId, agentName, assignedTask, dependsOn: [agentId] }]
 */
async function _dispatchGroupTasksInternal(message, agents, config) {
  try {
    const heuristicSequential = _buildHeuristicSequentialDispatch(message, agents)
    const names = agents.map(p => p.name)
    const systemPrompt = `You are a task dispatcher for a group chat with multiple AI participants.
Parse the user's message and determine execution mode + per-participant assignments.

Participants: ${names.map(n => `"${n}"`).join(', ')}

## Execution Mode
Determine whether participants should respond CONCURRENTLY or SEQUENTIALLY:
- SEQUENTIAL: the message implies an ordered exchange — one speaks first, then another responds to them.
  Signals: "说完了回复", "先…再…", "等X说完", "one at a time", "then respond", "respond after", "take turns"
- CONCURRENT: all participants respond independently to the same prompt with no dependency.
  Signals: "同时", "都", "一起", "at the same time", "each of you", or no ordering language.
- Default to CONCURRENT when unclear.

## Task Assignment
- Look for participant-specific instructions, including natural-language name references such as "Bo Jun do X, Yifei do Y" or "Alice handles A while Bob handles B".
- Do NOT require an explicit "@Name:" pattern. Natural-language assignments are valid.
- Detect developer-reviewer workflows such as "implement then review", "fix then review again", "repeat until bug is solved", or "review until approved".
- For SEQUENTIAL mode: the first speaker's task should explicitly tell them to address the next participant by @mention (e.g. "Start the conversation with @Bob — address them directly"). The waiting participant's task describes what to do when their turn comes.
- For developer-reviewer workflows, default to SEQUENTIAL unless the user explicitly asked them to work in parallel.
- In developer-reviewer workflows, the reviewer should @mention the developer again ONLY if there are specific unresolved issues, failing checks, or requested changes.
- In developer-reviewer workflows, if the reviewer finds no concrete remaining issues, they should explicitly say the work is approved / complete and end WITHOUT any @mention.
- In developer-reviewer workflows, the developer should implement the requested changes and stop WITHOUT any @mention unless they are blocked or explicitly need another review round.
- For CONCURRENT mode: each participant's task should tell them to complete only their own portion, independently and in parallel.
- For CONCURRENT mode: do NOT tell participants to quote, hand off to, wait for, or @mention each other unless the user explicitly asked for interaction between them.
- For CONCURRENT mode: participants must not narrate, simulate, or quote the other participants' output. No faux transcript format like "[OtherName]: ...".
- Do NOT instruct agents to @mention unconditionally. Agents should only @mention when they genuinely need input from the other participant. When the discussion reaches a natural conclusion, agents should end without @mention so the conversation can terminate gracefully.
- If no explicit tasks, set assignedTask to null.
- dependsOn: list names of participants this person must wait for before speaking.

Reply with ONLY a JSON object:
{
  "executionMode": "concurrent" | "sequential",
  "dispatched": [
    { "agentName": "Alice", "assignedTask": "Start the conversation with @Bob — address them directly", "dependsOn": [] },
    { "agentName": "Bob", "assignedTask": "Respond to what Alice said", "dependsOn": ["Alice"] }
  ]
}`

    const userContent = `Message: "${message}"`

    const um = config.utilityModel
    if (!um?.provider || !um?.model) {
      logger.warn('agent:dispatch-group-tasks: no utilityModel configured, skipping dispatch')
      return heuristicSequential || { dispatched: null }
    }
    const providerCfg = (config.providers || []).find(p => p.id === um.provider) || (config.providers || []).find(p => p.type === um.provider && p.apiKey)
    if (!isTaskProvider(providerCfg) && (!providerCfg?.apiKey || !providerCfg?.baseURL)) {
      logger.warn('agent:dispatch-group-tasks: utilityModel missing credentials, skipping dispatch')
      return heuristicSequential || { dispatched: null }
    }

    let raw
    const providerType = providerCfg.type || um.provider
    const isOpenAI = providerType !== 'anthropic' && providerType !== 'openrouter' && providerType !== 'google'
    if (isTaskProvider({ type: providerType })) {
      raw = await _buildUtilityModelCaller(config)({ system: systemPrompt, prompt: userContent })
    } else if (isOpenAI) {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const cfg = {
        openaiApiKey: providerCfg.apiKey,
        openaiBaseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: um.model,
        _resolvedProvider: 'openai',
        defaultProvider: 'openai',
        _scenario: 'dispatch-group-tasks',
        ...(providerType !== 'openai' ? { _directAuth: true } : {}),
        provider: { type: providerType },
      }
      const oaiClient = new OpenAIClient(cfg)
      const resp = await oaiClient.getClient().chat.completions.create({
        model: um.model, ...oaiClient.tokenLimit(512),
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userContent }],
      })
      raw = resp.choices?.[0]?.message?.content || ''
    } else {
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const cfg = { apiKey: providerCfg.apiKey, baseURL: providerCfg.baseURL.replace(/\/+$/, ''), customModel: um.model, _scenario: 'dispatch-group-tasks' }
      const resp = await new AnthropicClient(cfg).getClient().messages.create({
        model: um.model, max_tokens: 512, system: systemPrompt,
        messages: [{ role: 'user', content: userContent }],
      })
      raw = resp.content.filter(b => b.type === 'text').map(b => b.text).join('').trim()
    }

    // Parse response — new format is a JSON object with executionMode + dispatched array
    // Fall back to legacy array format for backward compatibility
    let parsedObj = null
    const objMatch = raw.match(/\{[\s\S]*\}/m)
    if (objMatch) {
      try { parsedObj = JSON.parse(objMatch[0]) } catch { /* fall through */ }
    }
    const executionMode = parsedObj?.executionMode || 'concurrent'
    const rawDispatched = Array.isArray(parsedObj?.dispatched)
      ? parsedObj.dispatched
      : (() => { const m = raw.match(/\[[\s\S]*\]/m); return m ? JSON.parse(m[0]) : [] })()

    // Map names → IDs and resolve dependsOn to IDs
    const nameToId = Object.fromEntries(agents.map(p => [p.name.toLowerCase(), p.id]))
    const dispatched = rawDispatched
      .filter(d => d.agentName && d.assignedTask)
      .map(d => ({
        agentId:      nameToId[d.agentName.toLowerCase()] || null,
        agentName:    d.agentName,
        assignedTask: d.assignedTask,
        dependsOn:    (d.dependsOn || []).map(n => nameToId[n.toLowerCase()]).filter(Boolean),
      }))
      .filter(d => d.agentId)

    if (heuristicSequential && (executionMode !== 'sequential' || dispatched.length < heuristicSequential.dispatched.length)) {
      logger.agent('dispatch-group-tasks heuristic override', {
        modelExecutionMode: executionMode,
        modelAgents: dispatched.map(d => d.agentName),
        heuristicAgents: heuristicSequential.dispatched.map(d => d.agentName),
      })
      return heuristicSequential
    }

    logger.agent('dispatch-group-tasks', { executionMode, agents: dispatched.map(d => ({ name: d.agentName, deps: d.dependsOn.length, taskLen: d.assignedTask.length })) })
    return { dispatched, executionMode }
  } catch (err) {
    logger.error('agent:dispatch-group-tasks error', err.message)
    return _buildHeuristicSequentialDispatch(message, agents) || { dispatched: null }
  }
}

ipcMain.handle('agent:dispatch-group-tasks', async (event, { message, agents, config }) => {
  return _dispatchGroupTasksInternal(message, agents, config)
})

/**
 * Suggest chat title using utility model.
 *
 * Input:  { chatId, messages: [{role, content}], attempt }
 * Output: { success: boolean, clear: boolean, title?: string }
 */
ipcMain.handle('agent:suggest-chat-title', async (_event, { chatId, messages, attempt, fallbackAgentId }) => {
  try {
    const cfg = ds.readJSON(ds.paths().CONFIG_FILE, {})
    const um = cfg.utilityModel || {}

    // Resolve provider+model+credentials. Try utility model first; if it isn't
    // configured or its provider has no apiKey, fall back to the chat's main
    // system agent so users who skipped the utility-model wizard step still
    // get auto-titled chats. Last resort: any provider with an apiKey.
    let resolvedProvider = um.provider || null
    let resolvedModel    = um.model    || null
    const providers = cfg.providers || []
    let providerCfg = resolvedProvider
      ? providers.find(p => p.id === resolvedProvider) || providers.find(p => p.type === resolvedProvider && p.apiKey)
      : null

    if (providerCfg?.type === 'codex') {
      return { success: false, clear: false, error: 'Configured utility model is unavailable' }
    }
    if (!isTaskProvider(providerCfg) && (!providerCfg?.apiKey || !providerCfg?.baseURL)) {
      // Fallback 1: chat's primary agent's provider/model.
      if (fallbackAgentId) {
        const agentsData = normalizeAgents(ds.readAgentsCompat())
        const agent = agentsData.find(a => a.id === fallbackAgentId)
        if (agent?.providerId && agent?.modelId) {
          const agentProvCfg = (cfg.providers || []).find(p => (p.type === agent.providerId || p.id === agent.providerId) && p.apiKey)
          if (agentProvCfg?.apiKey && agentProvCfg?.baseURL) {
            resolvedProvider = agent.providerId
            resolvedModel    = agent.modelId
            providerCfg      = agentProvCfg
          }
        }
      }
      // Fallback 2: first provider with credentials, using its first model.
      if (!providerCfg?.apiKey || !providerCfg?.baseURL) {
        const anyProv = (cfg.providers || []).find(p => p.apiKey && p.baseURL)
        const anyModel = anyProv?.models?.[0]?.id || anyProv?.models?.[0]?.modelId || null
        if (anyProv && anyModel) {
          resolvedProvider = anyProv.type || anyProv.id
          resolvedModel    = anyModel
          providerCfg      = anyProv
        }
      }
    }

    if (!resolvedProvider || !resolvedModel || (!isTaskProvider(providerCfg) && (!providerCfg?.apiKey || !providerCfg?.baseURL))) {
      logger.warn('agent:suggest-chat-title: no usable provider for title generation', { chatId })
      return { success: false, clear: false, error: 'no usable provider' }
    }
    // Re-bind um to the resolved values so the rest of the handler uses them.
    const resolvedUm = { provider: resolvedProvider, model: resolvedModel }

    // Strictness ladder:
    //   attempt 1 (renderer's first checkpoint, currently turn 2) → BALANCED
    //   attempt 2 (renderer's second checkpoint, currently turn 5) → LENIENT
    //   later attempts → LENIENT
    // The strictness reduces over attempts since later attempts have more
    // conversation context and the user has waited long enough that ANY
    // reasonable title is preferable to "新建对话".
    const strictness = Number(attempt || 1) <= 1
      ? 'BALANCED'
      : 'LENIENT'

    const systemPrompt = `You generate concise chat titles.

Task:
1) Decide whether user intent is clear enough to assign a stable title.
2) If clear, generate one title.
3) If unclear, return clear=false and empty title.

Rules:
- Output ONLY valid JSON with shape: {"clear": boolean, "title": string}
- Title must be 4-30 characters
- No quotes, no punctuation suffix, no emoji
- Prefer concrete intent over generic wording
- Use the conversation language
- If confidence is low, return clear=false
- Strictness mode: ${strictness}`

    const convo = (messages || [])
      .map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${String(m.content || '').trim()}`)
      .filter(Boolean)
      .join('\n')

    const userContent = `Conversation:\n${convo}`

    let raw = ''
    const providerType = providerCfg.type || resolvedUm.provider
    const isOpenAI = providerType !== 'anthropic' && providerType !== 'openrouter' && providerType !== 'google'
    if (isTaskProvider({ type: providerType })) {
      raw = await _buildUtilityModelCaller(cfg)({ system: systemPrompt, prompt: userContent })
    } else if (isOpenAI) {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const clientCfg = {
        openaiApiKey: providerCfg.apiKey,
        openaiBaseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: resolvedUm.model,
        _resolvedProvider: 'openai',
        defaultProvider: 'openai',
        _scenario: 'suggest-title',
        ...(providerType !== 'openai' ? { _directAuth: true } : {}),
        provider: { type: providerType },
      }
      const oaiClient = new OpenAIClient(clientCfg)
      const resp = await oaiClient.getClient().chat.completions.create({
        model: resolvedUm.model,
        ...oaiClient.tokenLimit(120),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      })
      raw = resp.choices?.[0]?.message?.content || ''
    } else {
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const clientCfg = {
        apiKey: providerCfg.apiKey,
        baseURL: providerCfg.baseURL.replace(/\/+$/, ''),
        customModel: resolvedUm.model,
        _scenario: 'suggest-title',
      }
      const resp = await new AnthropicClient(clientCfg).getClient().messages.create({
        model: resolvedUm.model,
        max_tokens: 120,
        system: systemPrompt,
        messages: [{ role: 'user', content: userContent }],
      })
      raw = resp.content.filter(b => b.type === 'text').map(b => b.text).join('').trim()
    }

    const match = raw.match(/\{[\s\S]*\}/m)
    const parsed = match ? JSON.parse(match[0]) : null
    const clear = !!parsed?.clear
    const title = String(parsed?.title || '').trim().replace(/[\n\r\t]+/g, ' ')

    if (!clear || !title) {
      logger.agent('suggest-chat-title: not clear', { chatId, attempt, strictness, raw: raw.slice(0, 200) })
      return { success: true, clear: false }
    }

    const sanitized = title
      .replace(/["'`]+/g, '')
      .replace(/[.!?。！？]+$/g, '')
      .trim()

    if (!sanitized || sanitized.length < 2) {
      logger.agent('suggest-chat-title: title too short', { chatId, attempt, title })
      return { success: true, clear: false }
    }

    logger.agent('suggest-chat-title: ok', { chatId, attempt, title: sanitized })
    return { success: true, clear: true, title: sanitized }
  } catch (err) {
    logger.error('agent:suggest-chat-title error', err.message)
    return { success: false, clear: false, error: err.message }
  }
})

ipcMain.handle('agent:test-provider', async (_, { provider, providerId, apiKey, baseURL, utilityModel }) => {
  try {
    if (!utilityModel) {
      return { success: false, error: 'Missing required field: utilityModel' }
    }
    // Ollama runs locally with no auth — apiKey is optional.
    if (!apiKey && provider !== 'ollama') {
      return { success: false, error: 'Missing required field: apiKey' }
    }

    if (provider === 'google') {
      const { GoogleGenAI } = require('@google/genai')
      const gc = new GoogleGenAI({ apiKey })
      const start = Date.now()
      const resp = await gc.models.generateContent({
        model: utilityModel,
        contents: 'hi',
      })
      const ms = Date.now() - start
      const text = resp.candidates?.[0]?.content?.parts?.[0]?.text || ''
      return { success: true, ms, preview: text.slice(0, 40) }
    }

    if (!baseURL) {
      return { success: false, error: 'Missing required field: baseURL' }
    }

    const isOpenAI = provider !== 'anthropic' && provider !== 'openrouter' && provider !== 'google'

    if (isOpenAI) {
      const { OpenAIClient } = require('../agent/core/OpenAIClient')
      const cfg = {
        openaiApiKey: apiKey,
        openaiBaseURL: baseURL.replace(/\/+$/, ''),
        customModel: utilityModel,
        _resolvedProvider: 'openai',
        defaultProvider: 'openai',
        _scenario: 'test-provider',
        _directAuth: provider !== 'openai',
      }
      cfg.provider = { type: provider }
      const client = new OpenAIClient(cfg)
      const start = Date.now()
      const resp = await client.getClient().chat.completions.create({
        model: utilityModel,
        messages: [{ role: 'user', content: 'hi' }],
      })
      const ms = Date.now() - start
      const text = resp.choices?.[0]?.message?.content || ''
      return { success: true, ms, preview: text.substring(0, 40) }
    } else {
      // Anthropic or OpenRouter (both use AnthropicClient)
      const { AnthropicClient } = require('../agent/core/AnthropicClient')
      const cfg = {
        apiKey,
        baseURL: baseURL.replace(/\/+$/, ''),
        customModel: utilityModel,
        _scenario: 'test-provider',
      }
      const ac = new AnthropicClient(cfg)
      const client = ac.getClient()
      const start = Date.now()
      const resp = await client.messages.create({
        model: utilityModel,
        max_tokens: 8,
        messages: [{ role: 'user', content: 'hi' }],
      })
      const ms = Date.now() - start
      const text = resp.content?.filter(b => b.type === 'text').map(b => b.text).join('') || ''
      return { success: true, ms, preview: text.substring(0, 40) }
    }
  } catch (err) {
    logger.error('agent:test-provider error', err.message)
    const msg = err.message || 'Unknown error'
    const status = err.status || err.statusCode
    let friendly = msg
    if (status === 401 || status === 403 || /unauthorized|forbidden|invalid.*key/i.test(msg)) {
      friendly = `Authentication failed (${status || 'auth error'}) — check your API key`
    } else if (/header|ENOTFOUND|ECONNREFUSED/i.test(msg)) {
      friendly = `${msg} — check your Base URL and network connection`
    }
    return { success: false, error: friendly }
  }
})

ipcMain.handle('agent:get-context', (event, chatId) => {
  if (chatId && activeLoops.has(chatId)) return activeLoops.get(chatId).getContextSnapshot()
  if (chatId) return lastContextSnapshots.get(chatId) || null
  return null
})

// ── agent:send-message ────────────────────────────────────────────────────────
// Orchestrates the full send flow on the Node.js side for both single and group chats.
//   - Reads agents/config/MCP/tools/knowledge from disk
//   - Resolves respondingIds via @mention parsing + explicit audience mode
//   - Validates provider credentials; emits send_message_error chunk if invalid
//   - Builds per-agent isolated agentRuns[] via _buildAgentRuns
//   - Runs agents (single = runGroupRound([run]), group = concurrent first round + collaboration loop)
//   - Emits { type: 'send_message_complete', stickyTargetIds } when done
//
// Input (minimal params from Vue):
//   chatId             - chat identifier
//   messages           - raw messages array: { role, content, agentId, userAgentId }
//   groupIds           - all agent IDs in the group ([] for single)
//   isGroup            - true if group chat
//   text               - user's message text (for @mention parsing)
//   pendingAttachments - file attachments for first round
//   enabledSkills      - Vue-owned serialized enabled skill objects
//   stickyTargetIds    - legacy selected audience IDs from Vue
//   targetChatMeta     - { permissionMode, chatAllowList, chatDangerOverrides,
//                         maxOutputTokens, maxAgentRounds, mode, chatWorkingPath,
//                         modeTransitionPending, userAgentId, systemAgentId,
//                         groupAudienceMode, groupAudienceAgentIds }
ipcMain.handle('agent:send-message', async (event, {
  chatId, messages, groupIds, isGroup, text, pendingAttachments,
  enabledSkills, stickyTargetIds, targetChatMeta,
}) => {
  logger.agent('IPC agent:send-message received', { chatId, isGroup, groupIds })
  // What the user typed. Later rounds send synthetic handoff text, which must not set the reply language.
  const userTexts = recentUserTexts(messages)

  // ── parseMentions (same logic as src/utils/mentions.js) ──────────────────
  function parseMentions(text, agents) {
    if (!text || !agents || agents.length === 0) return { mentions: [], mentionAll: false }
    const mentionAll = /@all(?=\W|$)/i.test(text)
    const mentions = []
    const sorted = [...agents].sort((a, b) => b.name.length - a.name.length)
    for (const agent of sorted) {
      const escaped = agent.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const regex = new RegExp(`@${escaped}(?=\\W|$)`, 'i')
      if (regex.test(text) && !mentions.includes(agent.id)) mentions.push(agent.id)
    }
    return { mentions, mentionAll }
  }

  // ── Helper: run a batch of agentRuns concurrently ─────────────────────────
  async function runGroupRound(runList, roundMessages, attachments, trackMessages, fullCfg, allLoadedSkills) {
    const baseMessages = [...roundMessages]

    // Bail before emitting any agent_start if the user pressed stop. Without
    // this, every collab/sequential round after a stop creates a fresh
    // placeholder bubble that gets killed almost immediately — visible to the
    // user as ghost / empty bubbles.
    if (isChatCancelled(chatId)) {
      return runList.map(run => ({ agentId: run.agentId, agentName: run.agentName, success: false, error: 'Cancelled', text: '' }))
    }

    for (const run of runList) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_start', agentId: run.agentId, agentName: run.agentName } })
      }
    }

    const promises = runList.map(run => {
      if (run.external) {
        return runExternalMember({
          // The conversation as recorded, not the per-agent view built for model requests.
          run: { ...run, messages: [...trackMessages], attachments, assignedTask: run.agentPrompts?.assignedTask || null },
          chatId, chatMeta: targetChatMeta, config: fullCfg, dataDir: ds.paths().DATA_DIR,
          emit: chunk => _sendExternalChunk(event, chatId, chunk, fullCfg),
          registry: _externalRegistry, retrieveKnowledge,
          summarize: fullCfg.utilityModel?.provider && fullCfg.utilityModel?.model ? _buildUtilityModelCaller(fullCfg, chatId) : null,
          memoryConfirmation: _usesMemory(run) ? _takePendingMemory(chatId) : null,
        })
      }
      const loopKey = `${chatId}:${run.agentId}`
      const loopConfig = _normalizeLoopConfig({ ...run.config, agentArtifactsDir: ds.paths().AGENT_ARTIFACTS_DIR }, run.agentId)
      loopConfig.sandboxConfig = fullCfg.sandboxConfig || defaultSandbox()
      // Read from live state (updated by agent:update-permission-mode) so a
      // mid-turn permission flip propagates to NEW loops, not just the ones
      // already running.
      const _liveCM = _getLivePermState(chatId, { chatMode: targetChatMeta.permissionMode, chatAllowList: targetChatMeta.chatAllowList })
      loopConfig.chatPermissionMode = _liveCM.chatMode || 'inherit'
      loopConfig.chatAllowList = _liveCM.chatAllowList || []
      loopConfig.chatDangerOverrides = targetChatMeta.chatDangerOverrides || []
      // Global maxOutputTokens removed — see comment in agent.js earlier call site
      // Chat-level Anthropic thinking effort override; null/undefined lets the
      // provider default win in applyProviderCredsToConfig.
      if (targetChatMeta.effort) loopConfig.effort = targetChatMeta.effort
      loopConfig.smtpConfig = fullCfg.smtp || null
      loopConfig.mode = targetChatMeta.mode || 'chat'
      loopConfig.chatTitle = targetChatMeta.chatTitle || null
      loopConfig.chatWorkingPath = targetChatMeta.chatWorkingPath || null
      loopConfig.aiDocEnabled = targetChatMeta.aiDocEnabled !== false
      loopConfig.modeTransitionPending = targetChatMeta.modeTransitionPending || null
      loopConfig.dataPath     = ds.paths().DATA_DIR
      loopConfig.artifactPath = fullCfg.artifactPath || fullCfg.artyfactPath || ''
      loopConfig.skillsPath   = fullCfg.skillsPath   || ''
      loopConfig.DoCPath      = fullCfg.DoCPath      || ''
      loopConfig.memoryDir    = ds.paths().MEMORY_DIR
      loopConfig.chatId       = chatId
      _attachContextDeps(loopConfig, fullCfg)
      _injectCachedModelMaxOutputTokens(loopConfig)
      const loopConfigError = _validateLoopConfig(loopConfig)
      if (loopConfigError) {
        logger.error('agent:send-message invalid loop config', { chatId, agentId: run.agentId, error: loopConfigError })
        throw new Error(loopConfigError)
      }

      // Check if user already pressed stop before the loop was created (race condition fix)
      if (pendingStops.has(chatId)) {
        pendingStops.delete(chatId)
        logger.agent('agent:send-message — pendingStop found, skipping loop', { chatId, agentId: run.agentId })
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_end', agentId: run.agentId, agentName: run.agentName } })
        }
        return async () => ({ agentId: run.agentId, agentName: run.agentName, success: false, error: 'Cancelled before start', text: '' })
      }

      const accumulator = createChunkAccumulator()
      // Messages added to this reply, with the place each was read at.
      const steers = []
      loopConfig.steerable = true

      return (async () => {
        let activeLoop = null
        try {
          const runRagContext = await (async () => {
            if (!run.knowledgeConfig) return null
            try {
              const kCfg = { ...run.knowledgeConfig }
              const fileCfg = ds.readJSON(ds.paths().KNOWLEDGE_FILE, {})
              if (!kCfg.knowledgeBases || Object.keys(kCfg.knowledgeBases).length === 0) kCfg.knowledgeBases = fileCfg.knowledgeBases || {}
              const queryText = userTexts[0] || ''
              if (!queryText.trim()) return null
              const enabledKbIds = Object.entries(kCfg.knowledgeBases || {}).filter(([, c]) => c.enabled !== false).map(([kbId]) => kbId)
              if (enabledKbIds.length === 0) return null
              const allMatches = []
              for (const kbId of enabledKbIds) {
                try {
                  const r = await queryRAG({ query: queryText, knowledgeBaseId: kbId, topK: 5 })
                  if (r.success && r.matches.length > 0) allMatches.push(...r.matches)
                } catch {}
              }
              if (allMatches.length > 0) { allMatches.sort((a, b) => (b.score || 0) - (a.score || 0)); return allMatches.slice(0, 5) }
              return null
            } catch { return null }
          })()

          const runAgentPrompts = { ...(run.agentPrompts || {}), userTexts }
          const runMessages = run.messages || baseMessages

          // Inject pending memory facts
          const pendingBlock = !Object.prototype.hasOwnProperty.call(runAgentPrompts, 'memoryOverride') && _takePendingMemory(chatId)
          if (pendingBlock) runAgentPrompts.systemAgentPrompt = `${runAgentPrompts.systemAgentPrompt || ''}\n\n${pendingBlock}`

          const result = await withIsolatedAgentLoop({
            loopConfig,
            registrationKey:  loopKey,
            registrationMeta: { chatId, agentId: run.agentId, agentName: run.agentName, isGroup: true },
            systemAgentId:    run.agentId,
          }, async (loop) => {
            activeLoop = loop
            return await loop.run(
              runMessages,
              run.enabledAgents ?? [],
              run.enabledSkills ?? [],
              (chunk) => {
                // The window already has the added message; only its id travels back.
                const { messages: read, ...forward } = chunk?.type === 'steer_applied' ? chunk : {}
                for (const message of read || []) {
                  steers.push({ at: accumulator.getText().length, message: { role: 'user', content: message.text, _messageId: message.id, ...(message.attachments?.length ? { attachments: message.attachments } : {}) } })
                }
                if (!event.sender.isDestroyed()) {
                  event.sender.send('agent:chunk', { chatId, chunk: { ...(read ? forward : chunk), agentId: run.agentId, agentName: run.agentName } })
                }
                if (chunk?.type === 'permission_request') {
                  notifier.notifyPermissionRequest({
                    chatId,
                    agentName: run.agentName,
                    toolName:  chunk.toolName,
                    config:    fullCfg,
                  })
                }
                accumulator.onChunk(chunk)
              },
              attachments,
              runAgentPrompts,
              run.mcpServers ?? [],
              run.httpTools ?? [],
              runRagContext
            )
          })
          return { agentId: run.agentId, agentName: run.agentName, success: true, result, text: accumulator.getText(), steers, loadedSkills: activeLoop?.getLoadedSkills() }
        } catch (err) {
          // Include last user message and any accumulated LLM response in error log
          const lastUserMsg = [...(run.messages || baseMessages)].reverse().find(m => m.role === 'user')
          const lastUserText = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content.slice(0, 200) : ''
          const llmText = accumulator.getText()
          logger.error('agent:send-message run error', {
            chatId, agentId: run.agentId, error: err.message,
            lastUserMsg: lastUserText || '(empty)',
            llmResponse: llmText ? llmText.slice(0, 200) : '(none)',
          })
          // Send error chunk so UI can display it with detail tooltip
          if (!event.sender.isDestroyed()) {
            event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_error', agentId: run.agentId, agentName: run.agentName, errorCode: _classifyError(err), error: err.message, resetsAt: err.resetsAt ?? null } })
          }
          return { agentId: run.agentId, agentName: run.agentName, success: false, error: err.message, text: accumulator.getText(), steers }
        } finally {
          if (!event.sender.isDestroyed()) {
            event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_end', agentId: run.agentId, agentName: run.agentName } })
          }
          // Helper already unregistered; snapshot + usage from local reference.
          if (activeLoop) {
            try { lastContextSnapshots.set(loopKey, activeLoop.getContextSnapshot()) } catch {}
            const _pMetrics  = activeLoop.contextManager.getMetrics()
            const _pProvider = loopConfig.defaultProvider || loopConfig._resolvedProvider || _detectModelProviderType(loopConfig.customModel) || 'anthropic'
            const _pModel    = activeLoop.anthropicClient.resolveModel()
            accumulateUsage(chatId, {
              inputTokens:         _pMetrics.inputTokens         || 0,
              outputTokens:        _pMetrics.outputTokens        || 0,
              cacheCreationTokens: _pMetrics.cacheCreationInputTokens || 0,
              cacheReadTokens:     _pMetrics.cacheReadInputTokens     || 0,
            }, _pProvider, _pModel).catch(() => {})
          }
        }
      })()
    })

    const results = await Promise.all(promises)

    for (const r of results) {
      _recordReply(trackMessages, r)
      if (r.text) {
        logger.agent(`[collab-debug] trackMessages.push agentId=${r.agentId} textLen=${r.text.length}`, { chatId })
      } else {
        logger.agent(`[collab-debug] runGroupRound result has NO text for agentId=${r.agentId}`, { chatId })
      }
      // Accumulate skills that were actually loaded by the LLM via load_skill tool
      if (r.loadedSkills && r.loadedSkills.size > 0) {
        if (!allLoadedSkills.has(r.agentId)) allLoadedSkills.set(r.agentId, new Map())
        const agentCache = allLoadedSkills.get(r.agentId)
        for (const [id, content] of r.loadedSkills) agentCache.set(id, content)
        chatLoadedSkills.set(chatId, allLoadedSkills)
      }
    }

    return results
  }

  function buildGroupApiMessages(responderId, sourceMessages, groupAgentsList, allAgents, loadedSkills) {
    const currentUserAgentId = targetChatMeta.userAgentId || null
    const agentsById = Object.fromEntries((allAgents || []).map(a => [a.id, a]))

    const messages = sourceMessages
      .filter(m => (m.role === 'user' && !!m.content) || (m.role === 'assistant' && !!(m.content || m.toolCalls)))
      .map(m => {
        // History from the window carries _agentId; replies added during this turn carry agentId.
        const authorId = m.agentId || m._agentId
        if (m.role === 'assistant' && authorId && authorId !== responderId) {
          const other = groupAgentsList.find(a => a.id === authorId)
          return { role: 'assistant', content: `[${other?.name || 'Agent'}]: ${_peerView(m)}` }
        }
        if (m.role === 'user' && m.userAgentId && m.userAgentId !== currentUserAgentId) {
          const previousUser = agentsById[m.userAgentId]
          return { role: 'user', content: `[${previousUser?.name || 'Previous User'}]: ${m.content}`, ..._files(m) }
        }
        return { role: m.role, content: m.content, ..._own(m) }
      })

    return messages
  }

  // ── Collaboration loop ─────────────────────────────────────────────────────
  async function triggerCollaboration(trackMessages, groupAgents, groupIdsArr, allData, fullCfg, iterationCount, prevMsgCount, allLoadedSkills) {
    if (isChatCancelled(chatId)) return
    const MAX_ITERATIONS = Math.min(100, Math.max(1, targetChatMeta.maxAgentRounds ?? 10))

    const newMessages = trackMessages.slice(prevMsgCount)
      .filter(m => m.role === 'assistant' && m.agentId && groupIdsArr.includes(m.agentId) && m.content)

    const nextRespondingSet = new Set()
    for (let msgIdx = 0; msgIdx < newMessages.length; msgIdx++) {
      const msg = newMessages[msgIdx]
      const { mentions } = parseMentions(msg.content, groupAgents)
      const others = mentions.filter(id => id !== msg.agentId)
      if (others.length === 0) continue

      let addressees = others
      if (others.length >= 2) {
        try {
          const mentionedAgents = others.map(id => { const a = groupAgents.find(g => g.id === id); return a ? { id, name: a.name } : null }).filter(Boolean)
          const result = await _resolveAddresseesInternal(msg.content, mentionedAgents, fullCfg).catch(() => null)
          if (result?.addresseeIds?.length > 0) addressees = result.addresseeIds
        } catch {}
      }

      for (const id of addressees) {
        // Skip if this addressee already replied AFTER the current message —
        // covers both collab iter > 0 and iter 0 (where initial sequential
        // dispatch may have already run multiple addressees, and re-firing
        // them via collab causes the "double-reply" symptom).
        const alreadyRepliedAfter = newMessages.slice(msgIdx + 1).some(m => m.agentId === id)
        if (!alreadyRepliedAfter) nextRespondingSet.add(id)
      }
    }
    if (nextRespondingSet.size === 0) return

    logger.agent(`[send-message] collaboration round ${iterationCount + 1}`, { chatId, agents: [...nextRespondingSet] })

    if (iterationCount >= MAX_ITERATIONS) {
      const summaryContent = `**Collaboration reached the maximum of ${iterationCount} iterations.** The agents were unable to reach a final resolution within the limit. Please review the conversation and decide how to proceed.`
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'collaboration_summary', content: summaryContent } })
      }
      return
    }

    const seqRespondingIds = [...nextRespondingSet]
    const nextLength = trackMessages.length

    for (const pid of seqRespondingIds) {
      const agent = groupAgents.find(a => a.id === pid)
      if (!agent) continue

      const seqApiMessages = buildGroupApiMessages(pid, trackMessages, groupAgents, allData.agents, allLoadedSkills)

      let guidance = ''
      if (iterationCount >= 2) {
        const originalPrompt = (userTexts[0] || '').slice(0, 500)
        if (iterationCount >= MAX_ITERATIONS - 2) {
          guidance = [`[WRAP-UP — Round ${iterationCount + 1}/${MAX_ITERATIONS}]`, `Original request: "${originalPrompt}"`, `You are approaching the collaboration limit.`, `Provide your FINAL answer or summary now.`, `Only @mention another agent if there is a critical unresolved blocker — otherwise END without @mention.`, `If you are reviewing work and there are no concrete remaining issues, explicitly say it is approved / complete and STOP without any @mention.`, `Do NOT introduce new topics or expand scope.`].join('\n')
        } else {
          guidance = [`[CHECKPOINT — Round ${iterationCount + 1}/${MAX_ITERATIONS}]`, `Original request: "${originalPrompt}"`, `Evaluate: is the original task complete?`, `If YES — provide final summary, end WITHOUT @mention.`, `If you are reviewing work and there are no concrete remaining issues, explicitly say it is approved / complete and STOP without any @mention.`, `If something specific remains, OR you are sending the work back to the previous speaker for rework / a follow-up — state what and @mention the relevant agent for ONLY that item. Phrases like "go fix it", "tell me when done", "let me know" without an explicit @mention silently end the conversation even though you expect a reply.`, `Do NOT expand scope beyond the original request.`, `Do NOT keep the loop alive with polite follow-ups, generic questions, or "anything else" style prompts.`].join('\n')
        }
      }

      const otherNames = groupAgents.filter(a => a.id !== pid).map(a => `@${a.name}`).join(' or ')
      _handOver(seqApiMessages, agent.name, otherNames, guidance)

      const roundRuns = _buildAgentRuns([pid], groupIdsArr, fullCfg, seqApiMessages, targetChatMeta, allData)
        .map(run => (run.external ? { ...run, guidance } : run))
      _injectSkillsIntoRuns(roundRuns, allLoadedSkills)
      await runGroupRound(roundRuns, seqApiMessages, [], trackMessages, fullCfg, allLoadedSkills)

      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'collaboration_round_done', agentId: pid } })
      }
    }

    await triggerCollaboration(trackMessages, groupAgents, groupIdsArr, allData, fullCfg, iterationCount + 1, nextLength, allLoadedSkills)
  }

  // ── Fire async — return immediately to Vue ─────────────────────────────────
  ;(async () => {
    // Fresh send clears any stale cancellation flag from a prior aborted turn.
    // Without this, isChatCancelled stays true (auto-clears after 30s) and the
    // collaboration loop / sequential dispatch would refuse to run new agents.
    clearChatCancelled(chatId)
    // Seed live permission state from the IPC payload. agent:update-permission-mode
    // mutates this map mid-turn, so any AgentLoop built during this turn reads
    // the latest mode (not the stale targetChatMeta closure).
    _setLivePermState(chatId, targetChatMeta?.permissionMode, targetChatMeta?.chatAllowList)
    // Early bail: user may have pressed stop before this IIFE even starts
    if (pendingStops.has(chatId)) {
      pendingStops.delete(chatId)
      logger.agent('agent:send-message IIFE — pendingStop at entry, aborting', { chatId })
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_complete', stickyTargetIds: stickyTargetIds || [] } })
      }
      return
    }

    // ALL orchestration must run inside this try so any throw — including disk-read /
    // normalize errors before the inner try below — is reported to the renderer via
    // send_message_error. Without this, a failure here leaves the renderer's isRunning
    // stuck true forever (no chunks ever arrive).
    let fullCfg, agentsData, mcpData, toolsData, knowledgeData
    let agentsById, safeSkills, allData
    let effectiveGroupIds, groupAgents, trackMessages
    try {
      fullCfg       = ds.readJSON(ds.paths().CONFIG_FILE, {})
      agentsData    = normalizeAgents(ds.readAgentsCompat())
      mcpData       = normalizeMcpServers(ds.readJSON(ds.paths().MCP_SERVERS_FILE, []))
      toolsData     = normalizeTools(ds.readJSON(ds.paths().TOOLS_FILE, {}))
      knowledgeData = ds.readJSON(ds.paths().KNOWLEDGE_FILE, {})

      agentsById = Object.fromEntries((agentsData || []).map(a => [a.id, a]))
      safeSkills = Array.isArray(enabledSkills) ? enabledSkills : []

      allData = { agents: agentsData, mcpServers: mcpData, tools: toolsData, knowledgeCfg: knowledgeData, enabledSkills: safeSkills }

      // Determine the group agents list for @mention parsing
      effectiveGroupIds = groupIds || []
      groupAgents = effectiveGroupIds.map(id => agentsById[id]).filter(Boolean).map(a => ({ id: a.id, name: a.name, description: a.description || '' }))

      // trackMessages mirrors the conversation for @mention scanning
      trackMessages = (messages || []).map(m => ({ ...m }))
    } catch (preErr) {
      logger.error('agent:send-message early-setup error', { chatId, error: preErr.message, stack: preErr.stack })
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_error', error: `Setup failed: ${preErr.message}` } })
        if (targetChatMeta?.modeTransitionPending) {
          event.sender.send('chat:clear-mode-transition-pending', { chatId })
        }
      }
      return
    }

    try {
      // ── Determine respondingIds ───────────────────────────────────────────
      let respondingIds = []

      if (isGroup) {
        const { mentions, mentionAll } = parseMentions(text || '', groupAgents)
        let initialIds
        const audienceMode = targetChatMeta?.groupAudienceMode || 'auto'
        const selectedAudienceIds = Array.isArray(targetChatMeta?.groupAudienceAgentIds)
          ? targetChatMeta.groupAudienceAgentIds
          : (Array.isArray(stickyTargetIds) ? stickyTargetIds : [])

        if (mentionAll) {
          initialIds = effectiveGroupIds
        } else if (mentions.length > 0) {
          // Apply resolveAddressees if 2+ mentions to disambiguate addressed vs referenced
          if (mentions.length >= 2) {
            const mentionedAgents = mentions.map(id => agentsById[id]).filter(Boolean).map(a => ({ id: a.id, name: a.name }))
            const resolved = await _resolveAddresseesInternal(text || '', mentionedAgents, fullCfg).catch(() => null)
            initialIds = resolved?.addresseeIds?.length > 0 ? resolved.addresseeIds : mentions
          } else {
            initialIds = mentions
          }
        } else if (audienceMode === 'all') {
          initialIds = effectiveGroupIds
        } else if (audienceMode === 'manual' && selectedAudienceIds.length > 0) {
          initialIds = selectedAudienceIds.filter(id => effectiveGroupIds.includes(id))
        } else if (_quotedMember(text, groupAgents)) {
          initialIds = [_quotedMember(text, groupAgents)]
        } else {
          const routed = await _routeGroupAudienceInternal(text || '', groupAgents, fullCfg, messages || []).catch(() => null)
          // With nobody chosen, the user is still talking to whoever spoke last.
          const last = _lastSpeaker(messages || [], effectiveGroupIds)
          initialIds = routed?.audienceIds?.length > 0 ? routed.audienceIds : (last ? [last] : effectiveGroupIds)
        }

        respondingIds = initialIds.filter(id => effectiveGroupIds.includes(id))
        if (respondingIds.length === 0) respondingIds = effectiveGroupIds
      } else {
        // Single agent
        const singleId = targetChatMeta.systemAgentId || effectiveGroupIds[0] || null
        if (singleId) respondingIds = [singleId]
      }

      if (respondingIds.length === 0) {
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_error', error: 'No agents found to respond.' } })
        }
        return
      }

      // ── Single-agent: validate provider ──────────────────────────────────
      if (!isGroup) {
        const singleId = respondingIds[0]
        const agent = agentsById[singleId]
        if (agent && !isExternalAgent(agent, fullCfg)) {
          const resolvedProvider = targetChatMeta.agentOverrides?.[singleId]?.providerId || targetChatMeta.agentModelOverrides?.[singleId]?.provider || agent.providerId || fullCfg.defaultProvider || 'anthropic'
          const isActive = _isProviderActive(fullCfg, resolvedProvider)
          if (!isActive) {
            if (!event.sender.isDestroyed()) {
              event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_error', error: `⚠️ Provider "${resolvedProvider}" for agent "${agent.name}" is not active. Please configure it in Settings.` } })
            }
            return
          }
        }
      }

      // ── Build agentRuns ───────────────────────────────────────────────────
      const rawRuns = _buildAgentRuns(respondingIds, effectiveGroupIds, fullCfg, messages || [], targetChatMeta, allData)
      // Emit errors for agents that failed validation (e.g. no model configured)
      for (const r of rawRuns) {
        if (r?._skipError && !event.sender.isDestroyed()) {
          event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_error', error: r._skipError } })
        }
      }
      const agentRuns = rawRuns.filter(r => r && !r._skipError)

      if (agentRuns.length === 0) {
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_error', error: 'Failed to build agent runs. Check agent provider configuration.' } })
        }
        return
      }

      // Tracks skills actually loaded by LLM via load_skill tool — persists across collaboration rounds
      // Seed from per-chat cache so subsequent user messages reuse previously loaded skills
      const allLoadedSkills = new Map(chatLoadedSkills.get(chatId) || [])

      // ── Echo explicit audience selection for completion event ─────────────
      const newStickyTargetIds = isGroup
        ? ((targetChatMeta?.groupAudienceMode === 'manual' && Array.isArray(targetChatMeta?.groupAudienceAgentIds))
          ? targetChatMeta.groupAudienceAgentIds
          : [])
        : (stickyTargetIds || [])

      // Inject previously loaded skill content into each agentRun's messages
      // so the LLM sees skill history and doesn't re-call load_skill on subsequent turns.
      // Must inject into run.messages (not effectiveMessages) because _buildAgentRuns sets
      // run.messages which overrides baseMessages inside runGroupRound.
      _injectSkillsIntoRuns(agentRuns, allLoadedSkills)

      let effectiveMessages = messages || []

      if (!isGroup) {
        // Single-agent path: run via runGroupRound (same infra, single element list)
        await runGroupRound(agentRuns, effectiveMessages, pendingAttachments || [], trackMessages, fullCfg, allLoadedSkills)

        // Collect snapshot for the inspector (same pattern as group path)
        const run = agentRuns[0]
        if (run) {
          const snap = lastContextSnapshots.get(`${chatId}:${run.agentId}`)
          if (snap) lastContextSnapshots.set(chatId, snap)
        }

        // Memory extraction
        const prevCount = lastExtractedMsgCount.get(chatId) || 0
        if ((messages || []).length - prevCount >= 10 && _usesMemory(agentRuns[0])) {
          lastExtractedMsgCount.set(chatId, (messages || []).length)
          const participants = agentRuns.map(r => ({ id: r.agentId, name: r.agentName, type: 'system' }))
          runMemoryExtraction(event, chatId, trackMessages, fullCfg, agentRuns[0].agentPrompts || {}, participants, prevCount)
        }

        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_complete', stickyTargetIds: newStickyTargetIds } })
          if (targetChatMeta.modeTransitionPending) {
            event.sender.send('chat:clear-mode-transition-pending', { chatId })
          }
        }
        _fireChatCompletionNotification(chatId, trackMessages, agentsById, fullCfg)
        return
      }

      // ── Group path ────────────────────────────────────────────────────────

      // Determine execution mode via dispatchGroupTasks
      let assignedTasks = {}
      let executionMode = 'concurrent'
      if (agentRuns.length > 1) {
        try {
          const dispatchResult = await _dispatchGroupTasksInternal(text || '', groupAgents, fullCfg)
          if (dispatchResult?.dispatched) {
            executionMode = dispatchResult.executionMode || 'concurrent'
            for (const t of dispatchResult.dispatched) assignedTasks[t.agentId] = t
          }
        } catch (err) {
          logger.warn('[send-message] dispatchGroupTasks failed (non-fatal)', err.message)
        }
      }

      // Apply assigned tasks to agentRuns
      for (const run of agentRuns) {
        const task = assignedTasks[run.agentId]
        if (task?.assignedTask) {
          run.agentPrompts = run.agentPrompts || {}
          run.agentPrompts.assignedTask = task.assignedTask
        }
      }

      // Determine firstRoundRuns
      let firstRoundRuns
      if (executionMode === 'sequential') {
        firstRoundRuns = agentRuns.filter(r => {
          const task = assignedTasks[r.agentId]
          return !task?.dependsOn || task.dependsOn.length === 0
        })
        if (firstRoundRuns.length === 0) {
          throw new Error('Group task dependencies contain a cycle')
        }
      } else {
        firstRoundRuns = agentRuns
      }

      const msgCountBeforeRun = trackMessages.length

      const firstResults = await runGroupRound(firstRoundRuns, effectiveMessages, pendingAttachments || [], trackMessages, fullCfg, allLoadedSkills)

      // Run sequential dependents if executionMode is sequential
      if (executionMode === 'sequential') {
        const firstRoundIds = new Set(firstRoundRuns.map(r => r.agentId))
        const remainingRuns = agentRuns.filter(r => !firstRoundIds.has(r.agentId))
        const successful = new Set(firstResults.filter(result => result.success).map(result => result.agentId))
        const failed = new Set(firstResults.filter(result => !result.success).map(result => result.agentId))
        while (remainingRuns.length > 0) {
          if (isChatCancelled(chatId)) break
          const index = remainingRuns.findIndex(run =>
            (assignedTasks[run.agentId]?.dependsOn || []).every(id => successful.has(id))
          )
          if (index < 0) {
            logger.warn('[send-message] unresolved group dependencies', {
              agents: remainingRuns.map(run => run.agentId),
              failed: [...failed],
            })
            for (const pending of remainingRuns) {
              if (!event.sender.isDestroyed()) {
                event.sender.send('agent:chunk', { chatId, chunk: { type: 'agent_error', agentId: pending.agentId, agentName: pending.agentName, error: 'A required agent failed or the group task dependencies contain a cycle.' } })
              }
            }
            break
          }
          const [run] = remainingRuns.splice(index, 1)
          const seqApiMessages = buildGroupApiMessages(run.agentId, trackMessages, groupAgents, allData.agents, allLoadedSkills)
          // Inject the same handoff nudge used by the collaboration loop. Without
          // this, the second sequential agent (e.g. the reviewer) sees the prior
          // agent's reply but no instruction that "feedback / rework requires
          // explicit @mention" — they self-impose a "wait quietly" rule and the
          // chain dies silently.
          const seqAgent = groupAgents.find(a => a.id === run.agentId)
          if (seqAgent) _handOver(seqApiMessages, seqAgent.name, groupAgents.filter(a => a.id !== run.agentId).map(a => `@${a.name}`).join(' or '))

          const nextRun = { ...run, messages: seqApiMessages }
          _injectSkillsIntoRuns([nextRun], allLoadedSkills)
          const [result] = await runGroupRound([nextRun], seqApiMessages, [], trackMessages, fullCfg, allLoadedSkills)
          if (result.success) successful.add(run.agentId)
          else failed.add(run.agentId)
        }
      }

      // Collaboration loop
      if (groupAgents.length >= 2) {
        logger.agent(`[collab-debug] entering collaboration. groupAgents=${groupAgents.length} trackMessages=${trackMessages.length} newSince=${trackMessages.length - msgCountBeforeRun}`, { chatId })
        await triggerCollaboration(trackMessages, groupAgents, effectiveGroupIds, allData, fullCfg, 0, msgCountBeforeRun, allLoadedSkills)
      }

      // Combine per-agent snapshots into a single chatId snapshot for the inspector
      const groupSnaps = agentRuns.map(run => {
        const snap = lastContextSnapshots.get(`${chatId}:${run.agentId}`)
        return snap ? { agentId: run.agentId, agentName: run.agentName, ...snap } : null
      }).filter(Boolean)
      if (groupSnaps.length > 0) {
        const base = { ...groupSnaps[0] }
        base.model = groupSnaps.map(s => `${s.agentName}: ${s.model || 'default'}`).join(' | ')
        base.agentSnapshots = groupSnaps
        lastContextSnapshots.set(chatId, base)
      }

      // Memory extraction
      const prevCount = lastExtractedMsgCount.get(chatId) || 0
      const memoryRuns = agentRuns.filter(_usesMemory)
      if ((messages || []).length - prevCount >= 10 && memoryRuns.length > 0) {
        lastExtractedMsgCount.set(chatId, (messages || []).length)
        const groupParticipants = memoryRuns.map(r => ({ id: r.agentId, name: r.agentName, type: 'system' }))
        runMemoryExtraction(event, chatId, trackMessages, fullCfg, memoryRuns[0].agentPrompts || {}, groupParticipants, prevCount)
      }

      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_complete', stickyTargetIds: newStickyTargetIds } })
        if (targetChatMeta.modeTransitionPending) {
          event.sender.send('chat:clear-mode-transition-pending', { chatId })
        }
      }
      _fireChatCompletionNotification(chatId, trackMessages, agentsById, fullCfg)
    } catch (err) {
      logger.error('agent:send-message orchestration error', { chatId, error: err.message })
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:chunk', { chatId, chunk: { type: 'send_message_error', error: err.message } })
        if (targetChatMeta.modeTransitionPending) {
          event.sender.send('chat:clear-mode-transition-pending', { chatId })
        }
      }
    }
  })()

  return { success: true }
})

}

module.exports = { register, activeLoops, activeLoopMeta, lastContextSnapshots, lastExtractedMsgCount, pendingMemoryFacts, runMemoryExtraction, _runStartupIndexRecovery, readMemoryFileSync, chatLoadedSkills, _buildSkillInjectionMessages, _injectSkillsIntoRuns, _buildUtilityModelCaller, registerLoop, unregisterLoop, consumePendingStop, markChatCancelled, isChatCancelled, clearChatCancelled, classifyError: _classifyError, buildExternalContext, retrieveKnowledge, handOver: _handOver, _organizingCaller }
