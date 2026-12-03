'use strict'

const { lookupExactModelPricing } = require('./modelDefaults')
const number = value => Number.isFinite(value) && value >= 0

/** Resolve exact catalog rates for the actual provider and model. Prices are USD per token. */
function resolvePricing({ modelId, providerType, providerId, dataDir, config = {} }) {
  const meta = lookupExactModelPricing(modelId, providerType, dataDir)
  const provider = config.provider?.type === providerType && (!providerId || config.provider.id === providerId) ? config.provider
    : providerId ? (config.providers || []).find(p => p.id === providerId && p.type === providerType) : null
  const override = provider?.modelSettings?.[modelId] || (provider === config.provider ? config._modelSettings?.[modelId] : null) || {}
  if (!meta && !(number(override.inputCostPerToken) && number(override.outputCostPerToken))) return null
  const inputOverridden = override.inputCostPerToken != null
  const thresholdKeys = Object.keys(meta || {}).map(key => key.match(/_above_(\d+)k_tokens/)).filter(Boolean)
  return {
    input: override.inputCostPerToken ?? meta?.input_cost_per_token,
    output: override.outputCostPerToken ?? meta?.output_cost_per_token,
    // A custom input rate must not be combined with another vendor's cache rate.
    cacheRead: inputOverridden ? null : meta?.cache_read_input_token_cost,
    cacheWrite: inputOverridden ? null : meta?.cache_creation_input_token_cost,
    cacheWrite1h: inputOverridden ? null : meta?.cache_creation_input_token_cost_above_1hr,
    supportsClaudeTtl: providerType === 'anthropic' || providerType === 'claude_code',
    threshold: thresholdKeys.length ? Math.min(...thresholdKeys.map(match => Number(match[1]) * 1000)) : null,
  }
}

/** Return null whenever the actual input split or any relevant rate is unknown. */
function calculateCost(pricing, metrics) {
  if (!pricing || !metrics) return null
  const { inputTokens: input, outputTokens: output, cacheReadInputTokens: read, cacheCreationInputTokens: write } = metrics
  if (![input, output, read, write].every(number)) return null
  if (metrics.cacheReadAvailable === false || metrics.cacheWriteAvailable === false || metrics.cacheTotalAvailable === false) return null
  if (pricing.threshold != null && input + read + write > pricing.threshold) return null
  let writeCost = 0
  if (write > 0) {
    const fiveMinute = metrics.cacheWrite5mTokens
    const oneHour = metrics.cacheWrite1hTokens
    if (!pricing.supportsClaudeTtl || !number(fiveMinute) || !number(oneHour) || fiveMinute + oneHour !== write) return null
    if ((fiveMinute > 0 && !number(pricing.cacheWrite)) || (oneHour > 0 && !number(pricing.cacheWrite1h))) return null
    writeCost = fiveMinute * (pricing.cacheWrite || 0) + oneHour * (pricing.cacheWrite1h || 0)
  }
  if ((input > 0 && !number(pricing.input)) || (output > 0 && !number(pricing.output)) || (read > 0 && !number(pricing.cacheRead))) return null
  return input * (pricing.input || 0) + output * (pricing.output || 0) + read * (pricing.cacheRead || 0) + writeCost
}

function createRoundCost(pricing) {
  let total = 0
  let valid = true
  let pending = false
  let count = 0
  return {
    begin() { if (pending) valid = false; pending = true },
    invalidate() { valid = false },
    record(metrics) {
      if (!pending) { valid = false; return }
      pending = false
      const cost = calculateCost(pricing, metrics)
      if (cost == null) valid = false
      else { total += cost; count++ }
    },
    value() { return valid && !pending && count ? total : null },
  }
}

module.exports = { resolvePricing, calculateCost, createRoundCost }
