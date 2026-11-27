/**
 * ContextAssembler — composition root for pre-call history assembly.
 * Replaces the bare sliceToLastNTurns call in agentLoop.js.
 *
 * Pipeline: resolveBudget → windowHistory → ensureSummary → retrieve.
 * Fast path: when nothing is evicted, return messages unchanged.
 */
const { resolveBudget } = require('./BudgetResolver')
const { windowHistory } = require('./HistoryWindower')
const { ensureSummary } = require('./Summarizer')
const { retrieve, normalizeContent } = require('./RetrievalInjector')

function _lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      return typeof messages[i].content === 'string' ? messages[i].content : ''
    }
  }
  return ''
}

// Synthetic context is injected as a user message so it survives provider
// message-format conversion uniformly (matches how trim notices are injected).
function _contextMessage(label, text) {
  return { role: 'user', content: `[${label}]\n${text}` }
}

async function assemble({
  messages, chatId, agentKey, modelId, providerType, modelContextWindow,
  chatStore, utilityModelCaller, estimateTokens,
}) {
  const budget = resolveBudget({ modelId, providerType, modelContextWindow })
  const { kept, evicted } = windowHistory(messages, budget.verbatimBudget, { estimateTokens })

  // Fast path: whole history fits — behave like today (minus the 20-turn cap).
  if (evicted.length === 0) {
    return { messages: kept, budget, summaryStrategy: null }
  }

  const summary = await ensureSummary({ chatId, agentKey, evicted, chatStore, utilityModelCaller })
  const prefix = []
  if (summary.summaryBlock) {
    prefix.push(_contextMessage('Summary of earlier conversation', summary.summaryBlock))
  }

  let verbatim = kept
  if (summary.unsummarized?.length) {
    const notice = _contextMessage('History incomplete', 'Some earlier turns were omitted.')
    const historyBudget = budget.verbatimBudget + budget.summaryReserve
    const summaryTokens = prefix.reduce((tokens, msg) => tokens + estimateTokens(msg), 0)
    const history = [...summary.unsummarized, ...kept]
    const available = historyBudget - summaryTokens
    const fallback = windowHistory(history, available, { estimateTokens })
    if (fallback.evicted.length > 0) {
      // Keep the recent window unchanged if it already consumes the budget.
      const recentTokens = kept.reduce((tokens, msg) => tokens + estimateTokens(msg), 0)
      const budgetWithNotice = Math.max(recentTokens, available - estimateTokens(notice))
      verbatim = windowHistory(history, budgetWithNotice, { estimateTokens }).kept
      prefix.push(notice)
    } else {
      verbatim = fallback.kept
    }
  }

  // Messages at this layer have no stable ids, so dedup retrieval against the
  // final verbatim window by normalized content instead.
  const keptContents = new Set(verbatim.map(m => normalizeContent(m.content)))
  const retrieval = await retrieve({
    chatId, query: _lastUserText(messages), excludeContents: keptContents, budget: budget.retrievalReserve, chatStore,
  })
  if (retrieval.retrievalBlock) {
    prefix.push(_contextMessage('Relevant earlier messages', retrieval.retrievalBlock))
  }

  return {
    messages: [...prefix, ...verbatim],
    budget,
    summaryStrategy: summary.strategy,
  }
}

module.exports = { assemble }
