/**
 * ContextManager — tracks token usage and triggers compaction when needed.
 *
 * Uses the Anthropic beta compaction API (compact-2026-01-12) for the Claude models that support it.
 * For other models, falls back to local truncation of older messages.
 *
 * Emits context usage metrics: { inputTokens, outputTokens, totalTokens, maxTokens, percentage }
 *
 * When maxContextTokens is not provided (unknown model), automatic compaction
 * thresholds do not fire. Safety is delegated to reactive compaction in the
 * agent loop, which triggers on provider `context_length_exceeded` errors.
 */
const { logger } = require('../../logger')

// Long requests are slow and expensive well before a very large window is full.
const MAX_COMPACT_TRIGGER = 200000

/** Claude Opus and Sonnet from 4.6 on, and Fable. Other models reject the compaction beta. */
function supportsNativeCompaction(model) {
  const id = String(model || '').toLowerCase()
  if (/claude-(fable|mythos)-/.test(id)) return true
  const match = /claude-(?:opus|sonnet)-(\d+)(?:[-.](\d{1,2})(?!\d))?/.exec(id)
  if (!match) return false
  const major = Number(match[1])
  return major > 4 || (major === 4 && Number(match[2] || 0) >= 6)
}

const CLEARED_RESULT = '[Old tool result cleared] Removed to save context. If you still need it, call the tool again, and write down what you need from new results before they are cleared too.'

// Added to the newest result while the older ones are still there to be written down.
const CLEAR_WARNING = '[Context is filling up: older tool results will soon be removed. Write down now, in your reply or a working file, what you still need from them.]'

// Replacing a shorter result would free next to nothing and lose receipts, paths and the like.
const MIN_CLEARABLE_CHARS = 500

const isClearable = content => (typeof content === 'string' ? content : JSON.stringify(content) || '').length > MIN_CLEARABLE_CHARS

const toolResults = message => message.role === 'tool' ? [message]
  : message.role === 'user' && Array.isArray(message.content) ? message.content.filter(block => block.type === 'tool_result') : []

/** The message with `change` applied to the content of each tool result it carries. */
function mapToolResults(message, change) {
  if (message.role === 'tool') return { ...message, content: change(message.content) }
  return { ...message, content: message.content.map(block => block.type === 'tool_result' ? { ...block, content: change(block.content) } : block) }
}

// A tool result travels as a user message; cutting there would separate it from its call.
const startsUserTurn = message => message.role === 'user' &&
  !(Array.isArray(message.content) && message.content.some(block => block?.type === 'tool_result'))

// Old results are rewritten or summarized once the messages fill this share of the window.
const PRESSURE_RATIO = 0.5
const CHARS_PER_TOKEN = 4
const KEEP_LAST_ASSISTANTS = 3

const sizeOf = messages => messages.reduce((sum, message) => sum + JSON.stringify(message).length, 0)

/** Index from which the newest replies and their results are protected; 0 when nothing is older. */
function protectedFrom(messages) {
  let replies = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && ++replies >= KEEP_LAST_ASSISTANTS) return i
  }
  return 0
}

class ContextManager {
  constructor(anthropicClient, maxContextTokens) {
    this.anthropicClient  = anthropicClient
    // When maxContextTokens is falsy the window is unknown; thresholds stay null
    // so shouldCompact() / isExhausted() / localTrim() never fire preemptively.
    this.hasKnownContext  = !!maxContextTokens
    this.maxContextTokens = this.hasKnownContext ? maxContextTokens : null
    this.compactTrigger   = this.hasKnownContext ? Math.min(Math.round(maxContextTokens * 0.70), MAX_COMPACT_TRIGGER) : null
    this.localTrimTarget  = this.hasKnownContext ? Math.round(maxContextTokens * 0.40) : null
    this.inputTokens  = 0
    this.outputTokens = 0
    this.cacheCreationInputTokens = 0
    this.cacheReadInputTokens = 0
    this.cacheReadAvailable = false
    this.cacheWriteAvailable = false
    this.cacheTotalAvailable = false
    this.compactionCount = 0
    this.warnedBeforeClearing = false
  }

  /** Update usage from an API response */
  updateUsage(response) {
    if (response.usage) {
      this.inputTokens  = response.usage.input_tokens  || 0
      this.outputTokens = response.usage.output_tokens || 0
      this.cacheCreationInputTokens = response.usage.cache_creation_input_tokens || 0
      this.cacheReadInputTokens     = response.usage.cache_read_input_tokens || 0
      this.cacheReadAvailable = Number.isFinite(response.usage.cache_read_input_tokens)
      this.cacheWriteAvailable = Number.isFinite(response.usage.cache_creation_input_tokens)
      this.cacheTotalAvailable = this.cacheReadAvailable && this.cacheWriteAvailable
    }
  }

  clearCacheUsage() {
    this.cacheReadInputTokens = 0
    this.cacheCreationInputTokens = 0
    this.cacheReadAvailable = false
    this.cacheWriteAvailable = false
    this.cacheTotalAvailable = false
  }

  /** OpenAI-compatible prompt_tokens includes any cached tokens. */
  updateOpenAiUsage(usage) {
    const total = usage?.prompt_tokens || 0
    const details = usage?.prompt_tokens_details
    const cached = details?.cached_tokens
    const written = details?.cache_write_tokens
    this.cacheReadAvailable = Number.isFinite(cached) && cached >= 0 && cached <= total
    this.cacheReadInputTokens = this.cacheReadAvailable ? cached : 0
    this.cacheWriteAvailable = Number.isFinite(written) && written >= 0 && written <= total - this.cacheReadInputTokens
    this.cacheCreationInputTokens = this.cacheWriteAvailable ? written : 0
    this.cacheTotalAvailable = this.cacheReadAvailable
    this.inputTokens = total - this.cacheReadInputTokens - this.cacheCreationInputTokens
    this.outputTokens = usage?.completion_tokens || 0
  }

  // Effective context-window occupancy = the full payload the model just processed.
  // With prompt caching, input_tokens is only the non-cached delta; cache_read and
  // cache_creation are the rest of the conversation. All three together is what
  // determines whether the next request will overflow.
  get effectiveInputTokens() {
    return this.inputTokens + this.cacheCreationInputTokens + this.cacheReadInputTokens
  }

  /** Get current context metrics */
  getMetrics() {
    const eff = this.effectiveInputTokens
    return {
      inputTokens:          this.inputTokens,
      outputTokens:         this.outputTokens,
      totalTokens:          this.inputTokens + this.outputTokens,
      effectiveInputTokens: eff,
      // Only report maxTokens/percentage when the model's context window is actually known;
      // otherwise emit 0 so the UI falls back to its own model lookup instead of displaying a fake value.
      maxTokens:                this.hasKnownContext ? this.maxContextTokens : 0,
      percentage:               this.hasKnownContext ? Math.round((eff / this.maxContextTokens) * 100) : 0,
      cacheCreationInputTokens: this.cacheCreationInputTokens,
      cacheReadInputTokens:     this.cacheReadInputTokens,
      cacheReadAvailable:       this.cacheReadAvailable,
      cacheWriteAvailable:      this.cacheWriteAvailable,
      cacheTotalAvailable:      this.cacheTotalAvailable && this.cacheReadAvailable,
      compactionCount:          this.compactionCount,
    }
  }

  /** Check whether we should compact before the next API call.
   *  Uses effectiveInputTokens so prompt-caching doesn't hide the real occupancy.
   *  Returns false when the window is unknown — reactive compaction handles
   *  the unknown-window case via provider error detection instead. */
  shouldCompact() {
    if (!this.hasKnownContext) return false
    return this.effectiveInputTokens >= this.compactTrigger
  }

  /** Check whether the context window is nearly exhausted (>90%).
   *  Returns false when the window is unknown. */
  isExhausted() {
    if (!this.hasKnownContext) return false
    return this.effectiveInputTokens >= this.maxContextTokens * 0.9
  }

  /**
   * Build API request parameters with compaction enabled.
   * Returns the params with beta headers and context_management set.
   */
  applyCompaction(params) {
    // Use beta endpoint with compaction
    return {
      ...params,
      betas: [...(params.betas || []), 'compact-2026-01-12'],
      context_management: {
        edits: [{ type: 'compact_20260112' }]
      }
    }
  }

  /**
   * Append assistant response content to messages, preserving compaction blocks.
   * CRITICAL: Must append response.content, not just text, to preserve compaction state.
   */
  appendAssistantContent(messages, responseContent) {
    messages.push({ role: 'assistant', content: responseContent })
  }

  /**
   * Two-stage tool result pruning to reduce context before compaction. Nothing is touched while there
   * is room (known window).
   * Stage 1 (soft trim): large tool results → keep head + tail, remove middle.
   * Stage 2 (hard clear): if still too big → replace the oldest large results with a placeholder until
   * there is room again. Before that, the newest result carries a one-time note to write things down.
   * Protects last KEEP_LAST_ASSISTANTS assistant messages from any pruning, and everything from
   * index `before` on when given.
   */
  pruneToolResults(messages, { before = Infinity } = {}) {
    const SOFT_TRIM_THRESHOLD_CHARS = 4000
    const HEAD_CHARS = 1500
    const TAIL_CHARS = 1500
    const WARN_RATIO = 0.35
    const CLEAR_TARGET_RATIO = 0.4

    if (!messages || messages.length === 0) return messages

    const cutoffIdx = Math.min(protectedFrom(messages), before)

    const msgs = messages.slice()
    const maxChars = this.hasKnownContext ? this.maxContextTokens * CHARS_PER_TOKEN : null
    // Rewriting history costs the model facts and the provider its prompt cache, so it waits until room
    // runs short. With an unknown window nobody can tell, and large old results are always shortened.
    const trimUntil = !maxChars || sizeOf(msgs) >= maxChars * PRESSURE_RATIO ? cutoffIdx : 0

    // Stage 1: soft trim large tool results before cutoff
    for (let i = 0; i < trimUntil; i++) {
      const msg = msgs[i]
      if (msg.role !== 'tool' && !(msg.role === 'user' && Array.isArray(msg.content))) continue

      // Anthropic tool_result format
      if (msg.role === 'user' && Array.isArray(msg.content)) {
        const newContent = msg.content.map(block => {
          if (block.type !== 'tool_result' || typeof block.content !== 'string' ||
              block.content.length <= SOFT_TRIM_THRESHOLD_CHARS) return block
          const content = block.content
          const trimmed = content.slice(0, HEAD_CHARS) +
            `\n...\n[Tool result trimmed: kept first ${HEAD_CHARS} and last ${TAIL_CHARS} chars of ${content.length} chars]\n...\n` +
            content.slice(-TAIL_CHARS)
          return { ...block, content: trimmed }
        })
        msgs[i] = { ...msg, content: newContent }
      }
      // OpenAI tool format
      if (msg.role === 'tool' && typeof msg.content === 'string') {
        const content = msg.content
        if (content.length > SOFT_TRIM_THRESHOLD_CHARS) {
          msgs[i] = { ...msg, content:
            content.slice(0, HEAD_CHARS) +
            `\n...\n[Tool result trimmed: kept first ${HEAD_CHARS} and last ${TAIL_CHARS} chars]\n...\n` +
            content.slice(-TAIL_CHARS)
          }
        }
      }
    }

    // Stage 2: hard clear if total chars still over threshold.
    // Skip stage 2 entirely when window is unknown — stage 1 soft trim already happened.
    if (!this.hasKnownContext) return msgs
    let totalChars = sizeOf(msgs)
    let clearedAny = false
    if (totalChars >= maxChars * PRESSURE_RATIO) {
      for (let i = 0; i < cutoffIdx && totalChars >= maxChars * CLEAR_TARGET_RATIO; i++) {
        if (!toolResults(msgs[i]).some(result => isClearable(result.content))) continue
        const before = JSON.stringify(msgs[i]).length
        msgs[i] = mapToolResults(msgs[i], content => isClearable(content) ? CLEARED_RESULT : content)
        totalChars -= before - JSON.stringify(msgs[i]).length
        clearedAny = true
      }
    }

    // The placeholder of a cleared result gives the same advice, so the note is only needed before that.
    if (!clearedAny && !this.warnedBeforeClearing && totalChars >= maxChars * WARN_RATIO &&
        msgs.some(m => toolResults(m).some(result => isClearable(result.content)))) {
      for (let i = msgs.length - 1; i >= 0; i--) {
        const newest = toolResults(msgs[i]).at(-1)
        if (!newest || typeof newest.content !== 'string') continue
        msgs[i] = mapToolResults(msgs[i], content => content === newest.content ? `${content}

${CLEAR_WARNING}` : content)
        this.warnedBeforeClearing = true
        break
      }
    }

    return msgs
  }

  /**
   * Local truncation for non-Opus models: trim older messages keeping
   * the system context and the last N messages.
   * When the window is unknown this is a no-op unless forced by a caller
   * (reactive compaction passes estimatedTokens=Infinity to bypass the guard).
   */
  localTrim(messages, estimatedTokens, preserveTurns = false) {
    if (this.hasKnownContext && estimatedTokens < this.compactTrigger) return messages
    if (messages.length <= 4) return messages

    logger.agent('ContextManager: local trim triggered', {
      msgCount: messages.length,
      estimated: estimatedTokens
    })

    // Keep first message (usually the first user message) and last 60% of messages
    const keepCount = Math.max(4, Math.floor(messages.length * 0.6))
    let firstKept = messages.length - keepCount
    while (firstKept > 0 && !startsUserTurn(messages[firstKept])) firstKept--
    if (firstKept === 0) return messages
    const trimmed = [
      // Insert a summary marker
      { role: 'user', content: '[Earlier conversation was trimmed to fit context window]' },
      { role: 'assistant', content: 'Understood. I have the recent context and will continue from here.' },
      ...messages.slice(firstKept)
    ]

    logger.agent('ContextManager: trimmed', {
      before: messages.length,
      after: trimmed.length
    })

    return trimmed
  }
}

module.exports = { ContextManager, supportsNativeCompaction, startsUserTurn, protectedFrom, sizeOf, PRESSURE_RATIO, CHARS_PER_TOKEN }
