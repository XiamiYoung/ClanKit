// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { resolvePricing, calculateCost, createRoundCost } = require('../roundCost')
let dir
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-pricing-'))
  fs.writeFileSync(path.join(dir, 'litellm-models.json'), JSON.stringify({
    'gpt-tiered': { litellm_provider: 'openai', input_cost_per_token: 0.001, output_cost_per_token: 0.002, cache_read_input_token_cost: 0.0001, input_cost_per_token_above_100k_tokens: 0.002, output_cost_per_token_above_100k_tokens: 0.003, cache_read_input_token_cost_above_100k_tokens: 0.0002, input_cost_per_token_above_100k_tokens_priority: 0.9 },
    'gpt-test': { litellm_provider: 'openai', input_cost_per_token: 0.001, output_cost_per_token: 0.002, cache_read_input_token_cost: 0.0001, cache_creation_input_token_cost: 0.00125, input_cost_per_token_above_100k_tokens: 0.005 },
    'claude-test': { litellm_provider: 'anthropic', input_cost_per_token: 0.003, output_cost_per_token: 0.01, cache_read_input_token_cost: 0.0003, cache_creation_input_token_cost: 0.004, cache_creation_input_token_cost_above_1hr: 0.006 },
  }))
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const metrics = { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 20, cacheCreationInputTokens: 0, cacheReadAvailable: true, cacheWriteAvailable: true, cacheTotalAvailable: true }
describe('round cost', () => {
  it('requires an exact model and provider, including external provider aliases', () => {
    expect(resolvePricing({ modelId: 'gpt-test', providerType: 'codex', dataDir: dir })).toMatchObject({ input: 0.001, cacheRead: 0.0001, tiers: [{ threshold: 100000, input: 0.005 }] })
    expect(resolvePricing({ modelId: 'gpt-test-new', providerType: 'codex', dataDir: dir })).toBeNull()
    expect(resolvePricing({ modelId: 'gpt-test', providerType: 'claude_code', dataDir: dir })).toBeNull()
  })
  it('only applies overrides for the exact provider id and does not guess cache rates', () => {
    const config = { providers: [{ id: 'one', type: 'codex', modelSettings: { 'gpt-test': { inputCostPerToken: 0.01 } } }] }
    const noId = resolvePricing({ modelId: 'gpt-test', providerType: 'codex', dataDir: dir, config })
    expect(noId.input).toBe(0.001)
    const overridden = resolvePricing({ modelId: 'gpt-test', providerType: 'codex', providerId: 'one', dataDir: dir, config })
    expect(overridden.input).toBe(0.01)
    expect(calculateCost(overridden, metrics)).toBeNull()
  })
  it('accepts complete user-set rates for an unknown model on the selected provider', () => {
    const config = { providers: [{ id: 'one', type: 'custom', modelSettings: { 'unknown': { inputCostPerToken: 0.01, outputCostPerToken: 0.02 } } }] }
    const pricing = resolvePricing({ modelId: 'unknown', providerType: 'custom', providerId: 'one', dataDir: dir, config })
    expect(calculateCost(pricing, { ...metrics, cacheReadInputTokens: 0 })).toBeCloseTo(0.2)
    expect(calculateCost(pricing, metrics)).toBeNull()
    expect(resolvePricing({ modelId: 'unknown', providerType: 'custom', providerId: 'other', dataDir: dir, config })).toBeNull()
  })
  it('prices all non-overlapping categories and rejects unknown split, TTL and unlisted long-tier rates', () => {
    const pricing = resolvePricing({ modelId: 'gpt-test', providerType: 'codex', dataDir: dir })
    expect(calculateCost(pricing, metrics)).toBeCloseTo(0.022)
    expect(calculateCost(pricing, { ...metrics, cacheReadAvailable: false })).toBeNull()
    expect(calculateCost(pricing, { ...metrics, cacheWriteAvailable: false })).toBeNull()
    expect(calculateCost(pricing, { ...metrics, cacheCreationInputTokens: 1 })).toBeNull()
    expect(calculateCost(pricing, { ...metrics, inputTokens: 100000 })).toBeNull()
    expect(calculateCost({ ...pricing, output: null }, metrics)).toBeNull()
  })
  it('prices a request above the threshold at the long-context rates', () => {
    const pricing = resolvePricing({ modelId: 'gpt-tiered', providerType: 'codex', dataDir: dir })
    expect(calculateCost(pricing, { ...metrics, cacheReadInputTokens: 99990 })).toBeCloseTo(0.01 + 0.01 + 9.999)
    expect(calculateCost(pricing, { ...metrics, cacheReadInputTokens: 100000 })).toBeCloseTo(0.02 + 0.015 + 20)
  })
  it('picks the tier of a multi-request total from the range of request sizes', () => {
    const pricing = resolvePricing({ modelId: 'gpt-tiered', providerType: 'codex', dataDir: dir })
    const total = { ...metrics, cacheReadInputTokens: 250000 }
    expect(calculateCost(pricing, total, { min: 60000, max: 90000 })).toBeCloseTo(0.01 + 0.01 + 25)
    expect(calculateCost(pricing, total, { min: 110000, max: 140000 })).toBeCloseTo(0.02 + 0.015 + 50)
    expect(calculateCost(pricing, total, { min: 90000, max: 140000 })).toBeNull()
  })
  it('does not apply catalog long-context rates over user-set rates', () => {
    const config = { providers: [{ id: 'one', type: 'codex', modelSettings: { 'gpt-tiered': { inputCostPerToken: 0.01, outputCostPerToken: 0.02 } } }] }
    const pricing = resolvePricing({ modelId: 'gpt-tiered', providerType: 'codex', providerId: 'one', dataDir: dir, config })
    expect(calculateCost(pricing, { ...metrics, cacheReadInputTokens: 0, inputTokens: 100001 })).toBeNull()
  })
  it('prices cache writes only with a complete observed Claude TTL breakdown', () => {
    const pricing = resolvePricing({ modelId: 'claude-test', providerType: 'claude_code', dataDir: dir })
    const usage = { ...metrics, cacheCreationInputTokens: 10, cacheWrite5mTokens: 6, cacheWrite1hTokens: 4 }
    expect(calculateCost(pricing, usage)).toBeCloseTo(0.134)
    expect(calculateCost(pricing, { ...usage, cacheWrite1hTokens: undefined })).toBeNull()
  })
  it('sums a full multi-call round and invalidates any incomplete call', () => {
    const pricing = resolvePricing({ modelId: 'gpt-test', providerType: 'codex', dataDir: dir })
    const round = createRoundCost(pricing)
    round.begin(); round.record(metrics)
    round.begin(); round.record(metrics)
    expect(round.value()).toBeCloseTo(0.044)
    round.begin()
    expect(round.value()).toBeNull()
    round.record(null)
    expect(round.value()).toBeNull()
  })
})
