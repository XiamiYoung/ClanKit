import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { createRequire } from 'node:module'

// vi.mock() does NOT reliably intercept internal `require()` calls inside CJS
// modules (see LESSONS.md: "Vitest 4.x ... monkey-patch the CJS singleton").
// Instead we grab the real singletons via `createRequire` and mutate them —
// `module.exports` is shared, so the CUT sees our stubs through its own
// `const ds = require('../lib/dataStore')` binding.
const require_ = createRequire(import.meta.url)
const ds = require_('../../lib/dataStore')
const { logger } = require_('../../logger')

const mockReadAgentsCompat = vi.fn()

const origReadAgentsCompat = ds.readAgentsCompat
const origWarn = logger.warn

beforeAll(() => {
  ds.readAgentsCompat = mockReadAgentsCompat
  logger.warn = vi.fn()
})
afterAll(() => {
  ds.readAgentsCompat = origReadAgentsCompat
  logger.warn = origWarn
})

// Dynamic import AFTER mutating the singletons so any load-time captures
// inside the CUT see the stubs.
const {
  isProviderActive,
  isOpenAICompatibleProvider,
  applyProviderCredsToConfig,
  buildHeuristicSequentialDispatch,
  normalizeLoopConfig,
  validateLoopConfig,
} = await import('../agentRuntimeUtils')

describe('agentRuntimeUtils regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // readAgentsCompat returns the legacy agents.json shape — normalizeAgents
    // flattens both sections back into a single array.
    mockReadAgentsCompat.mockReturnValue({
      agents: {
        categories: [],
        items: [
          {
            id: 'agent-yifei',
            name: 'Ding Yifei',
            providerId: 'provider-deepseek-uuid',
            modelId: 'deepseek-chat',
          },
        ],
      },
      personas: { categories: [], items: [] },
    })
  })

  it('normalizes UUID-backed DeepSeek providers into OpenAI-compatible loop config', () => {
    const cfg = {
      providers: [
        {
          id: 'provider-deepseek-uuid',
          type: 'deepseek',
          apiKey: 'deepseek-key',
          baseURL: 'https://api.deepseek.com/',
          model: 'deepseek-chat',
        },
      ],
    }

    const normalized = normalizeLoopConfig(cfg, 'agent-yifei')

    expect(normalized.openaiApiKey).toBe('deepseek-key')
    expect(normalized.openaiBaseURL).toBe('https://api.deepseek.com')
    expect(normalized.defaultProvider).toBe('openai')
    expect(normalized._resolvedProvider).toBe('openai')
    expect(normalized._directAuth).toBe(true)
    expect(normalized.customModel).toBe('deepseek-chat')
    expect(normalized.apiKey).toBeUndefined()
    expect(normalized.baseURL).toBeUndefined()
  })

  it('fails fast when normalized OpenAI-compatible config is missing credentials', () => {
    const err = validateLoopConfig({
      defaultProvider: 'openai',
      _resolvedProvider: 'openai',
      customModel: 'deepseek-chat',
      openaiBaseURL: 'https://api.deepseek.com',
      openaiApiKey: '',
    })

    expect(err).toBe('Provider "openai" is missing apiKey')
  })

  it('detects Chinese ordered multi-agent requests and builds sequential dispatch', () => {
    const result = buildHeuristicSequentialDispatch('bo jun 先回答，yifei 等他说完再补充。', [
      { id: 'bojun', name: 'bo jun' },
      { id: 'yifei', name: 'yifei' },
    ])

    expect(result).toBeTruthy()
    expect(result.executionMode).toBe('sequential')
    expect(result.dispatched).toHaveLength(2)
    expect(result.dispatched[0]).toMatchObject({
      agentId: 'bojun',
      dependsOn: [],
    })
    expect(result.dispatched[1]).toMatchObject({
      agentId: 'yifei',
      dependsOn: ['bojun'],
    })
  })

  it('applies provider credentials for UUID-based DeepSeek providers directly', () => {
    const cfg = {
      providers: [
        {
          id: 'provider-deepseek-uuid',
          type: 'deepseek',
          apiKey: 'deepseek-key',
          baseURL: 'https://api.deepseek.com/',
          model: 'deepseek-chat',
        },
      ],
    }

    applyProviderCredsToConfig(cfg, 'provider-deepseek-uuid')

    expect(cfg.openaiApiKey).toBe('deepseek-key')
    expect(cfg.openaiBaseURL).toBe('https://api.deepseek.com')
    expect(cfg._directAuth).toBe(true)
    expect(cfg.defaultProvider).toBe('openai')
  })
})

describe('Claude subscription provider', () => {
  it('normalizes the provider without credentials and validates a model', () => {
    const cfg = {
      providers: [{ id: 'cs', type: 'claude_subscription', settings: { executablePath: '/x' }, model: 'm' }],
      provider: { id: 'cs' },
      apiKey: 'stale', baseURL: 'stale', openaiApiKey: 'stale', openaiBaseURL: 'stale', _directAuth: true,
    }
    const result = normalizeLoopConfig(cfg)
    expect(result.provider).toEqual({ type: 'claude_subscription', executablePath: '/x' })
    expect(result.customModel).toBe('m')
    for (const field of ['apiKey', 'baseURL', 'openaiApiKey', 'openaiBaseURL', '_directAuth']) expect(result[field]).toBeUndefined()
    expect(validateLoopConfig(result)).toBeNull()
    expect(validateLoopConfig({ ...result, customModel: '' })).toBeTruthy()
  })

  it('is active for chat and is not OpenAI compatible', () => {
    const cfg = { providers: [{ id: 'cs', type: 'claude_subscription' }] }
    expect(isProviderActive(cfg, 'cs')).toBe(true)
    expect(isOpenAICompatibleProvider('claude_subscription')).toBe(false)
  })

  it('rejects a deleted explicit provider without falling back to Anthropic', () => {
    mockReadAgentsCompat.mockReturnValue({ agents: { items: [{ id: 'missing-agent', providerId: 'deleted-subscription', modelId: 'claude-x' }] } })
    const cfg = { providers: [{ id: 'a', type: 'anthropic', apiKey: 'paid-key', baseURL: 'https://example.test' }], apiKey: 'paid-key' }
    const result = normalizeLoopConfig(cfg, 'missing-agent')
    expect(validateLoopConfig(result)).toBeTruthy()
    expect(result.apiKey).toBeUndefined()
    expect(result.openaiApiKey).toBeUndefined()
  })
})
