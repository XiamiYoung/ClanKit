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
  const sizes = Object.keys(meta || {}).map(key => key.match(/_above_(\d+)k_tokens/)?.[1]).filter(Boolean)
  // User-set rates say nothing about long requests, and catalog long-context rates must not replace them.
  const overridden = inputOverridden || override.outputCostPerToken != null
  const tiers = [...new Set(sizes.map(Number))].sort((a, b) => a - b).map(size => ({
    threshold: size * 1000,
    ...(overridden ? {} : rates(meta, `_above_${size}k_tokens`)),
  }))
  const base = rates(meta, '')
  return {
    input: override.inputCostPerToken ?? base.input,
    output: override.outputCostPerToken ?? base.output,
    // A custom input rate must not be combined with another vendor's cache rate.
    cacheRead: inputOverridden ? null : base.cacheRead,
    cacheWrite: inputOverridden ? null : base.cacheWrite,
    cacheWrite1h: inputOverridden ? null : base.cacheWrite1h,
    supportsClaudeTtl: providerType === 'anthropic' || providerType === 'claude_code',
    tiers,
  }
}

/** The standard (not batch, flex or priority) rates of one price tier. */
function rates(meta, suffix) {
  return {
    input: meta?.[`input_cost_per_token${suffix}`],
    output: meta?.[`output_cost_per_token${suffix}`],
    cacheRead: meta?.[`cache_read_input_token_cost${suffix}`],
    cacheWrite: meta?.[`cache_creation_input_token_cost${suffix}`],
    cacheWrite1h: meta?.[`cache_creation_input_token_cost_above_1hr${suffix}`],
  }
}

/**
 * Return null whenever the actual input split, price tier or any relevant rate is unknown.
 * `metrics` is one request, unless `requestSizes` gives the smallest and largest input of the
 * requests it totals.
 */
function calculateCost(pricing, metrics, requestSizes) {
  if (!pricing || !metrics) return null
  const { inputTokens: input, outputTokens: output, cacheReadInputTokens: read, cacheCreationInputTokens: write } = metrics
  if (![input, output, read, write].every(number)) return null
  if (metrics.cacheReadAvailable === false || metrics.cacheWriteAvailable === false || metrics.cacheTotalAvailable === false) return null
  const total = input + read + write
  const largest = Math.min(requestSizes?.max ?? total, total)
  const smallest = Math.min(requestSizes?.min ?? total, largest)
  const tierOf = size => (pricing.tiers || []).filter(tier => size > tier.threshold).at(-1)
  const tier = tierOf(largest)
  // Requests in different tiers cannot be priced from a total.
  if (tierOf(smallest) !== tier) return null
  const rate = tier || pricing
  let writeCost = 0
  if (write > 0) {
    const fiveMinute = metrics.cacheWrite5mTokens
    const oneHour = metrics.cacheWrite1hTokens
    if (!pricing.supportsClaudeTtl || !number(fiveMinute) || !number(oneHour) || fiveMinute + oneHour !== write) return null
    if ((fiveMinute > 0 && !number(rate.cacheWrite)) || (oneHour > 0 && !number(rate.cacheWrite1h))) return null
    writeCost = fiveMinute * (rate.cacheWrite || 0) + oneHour * (rate.cacheWrite1h || 0)
  }
  if ((input > 0 && !number(rate.input)) || (output > 0 && !number(rate.output)) || (read > 0 && !number(rate.cacheRead))) return null
  return input * (rate.input || 0) + output * (rate.output || 0) + read * (rate.cacheRead || 0) + writeCost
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
