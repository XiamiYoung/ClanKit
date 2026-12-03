/** Preserve the existing incremental input alongside reported cache breakdown. */
export function messageTokenUsage(metrics) {
  const input = (metrics.inputTokens || 0) + (metrics.cacheCreationInputTokens || 0)
  const output = metrics.outputTokens || 0
  const hasRead = metrics.cacheReadAvailable !== false && Number.isFinite(metrics.cacheReadInputTokens)
  const hasWrite = metrics.cacheWriteAvailable !== false && Number.isFinite(metrics.cacheCreationInputTokens)
  const cacheRead = hasRead ? metrics.cacheReadInputTokens : null
  if (!input && !output && !cacheRead) return null
  return { input, output, ...(hasRead ? { cacheRead, cacheComplete: metrics.cacheTotalAvailable !== false } : {}), ...(hasWrite ? { cacheWrite: metrics.cacheCreationInputTokens } : {}), ...(Object.hasOwn(metrics, 'roundCostUsd') ? { roundCostUsd: Number.isFinite(metrics.roundCostUsd) && metrics.roundCostUsd >= 0 ? metrics.roundCostUsd : null } : {}) }
}
