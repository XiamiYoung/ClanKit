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

// A tool result travels as a user message; cutting there would separate it from its call.
const startsUserTurn = message => message.role === 'user' &&
  !(Array.isArray(message.content) && message.content.some(block => block?.type === 'tool_result'))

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
    this.compactionCount = 0
  }

  /** Update usage from an API response */
  updateUsage(response) {
    if (response.usage) {
      this.inputTokens  = response.usage.input_tokens  || 0
      this.outputTokens = response.usage.output_tokens || 0
      this.cacheCreationInputTokens = response.usage.cache_creation_input_tokens || 0
      this.cacheReadInputTokens     = response.usage.cache_read_input_tokens || 0
    }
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
   * Two-stage tool result pruning to reduce context before compaction.
   * Stage 1 (soft trim): large tool results → keep head + tail, remove middle.
   * Stage 2 (hard clear): if still too big → replace old tool results with placeholder.
   * Protects last KEEP_LAST_ASSISTANTS assistant messages from any pruning.
   */
  pruneToolResults(messages) {
    const SOFT_TRIM_THRESHOLD_CHARS = 4000
    const HEAD_CHARS = 1500
    const TAIL_CHARS = 1500
    const HARD_CLEAR_RATIO = 0.5
    const KEEP_LAST_ASSISTANTS = 3
    const CHARS_PER_TOKEN = 4

    if (!messages || messages.length === 0) return messages

    // Find cutoff: protect last N assistant messages
    let assistantCount = 0
    let cutoffIdx = 0 // with fewer replies than that, nothing is old enough to prune
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') {
        assistantCount++
        if (assistantCount >= KEEP_LAST_ASSISTANTS) {
          cutoffIdx = i
          break
        }
      }
    }

    const msgs = messages.slice()

    // Stage 1: soft trim large tool results before cutoff
    for (let i = 0; i < cutoffIdx; i++) {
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
    const totalChars = msgs.reduce((sum, m) => sum + JSON.stringify(m).length, 0)
    const maxChars = this.maxContextTokens * CHARS_PER_TOKEN
    if (totalChars / maxChars < HARD_CLEAR_RATIO) return msgs

    for (let i = 0; i < cutoffIdx; i++) {
      const msg = msgs[i]
      if (msg.role === 'user' && Array.isArray(msg.content)) {
        const hasToolResult = msg.content.some(b => b.type === 'tool_result')
        if (hasToolResult) {
          msgs[i] = { ...msg, content: msg.content.map(b =>
            b.type === 'tool_result' ? { ...b, content: '[Old tool result cleared]' } : b
          )}
        }
      }
      if (msg.role === 'tool') {
        msgs[i] = { ...msg, content: '[Old tool result cleared]' }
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

module.exports = { ContextManager, supportsNativeCompaction }
