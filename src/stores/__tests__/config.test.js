import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('uuid', () => ({ v4: () => 'mock-uuid-provider' }))
vi.mock('../../services/storage', () => ({
  storage: {
    getConfig: vi.fn().mockResolvedValue({}),
    saveConfig: vi.fn().mockResolvedValue(true),
  },
}))

vi.stubGlobal('window', {
  ...globalThis.window,
  electronAPI: {
    getEnvPaths: vi.fn().mockResolvedValue({}),
  },
})

import { useConfigStore, PROVIDER_PRESETS } from '../config'
import { storage } from '../../services/storage'
import { en, zh } from '../../i18n'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

describe('configStore', () => {
  // ── Provider CRUD ──
  describe('provider management', () => {
    it('addProvider creates a provider with preset defaults', () => {
      const store = useConfigStore()
      const p = store.addProvider('anthropic')
      expect(p.id).toBe('mock-uuid-provider')
      expect(p.type).toBe('anthropic')
      expect(p.baseURL).toBe('https://api.anthropic.com')
      expect(p.apiKey).toBe('')
      // isActive field has been removed — usability is decided by apiKey alone.
      expect(p.isActive).toBeUndefined()
      expect(store.config.providers).toHaveLength(1)
    })

    it('addProvider uses custom preset for unknown type', () => {
      const store = useConfigStore()
      const p = store.addProvider('custom')
      expect(p.type).toBe('custom')
      expect(p.settings.protocol).toBe('openai')
    })

    it('removeProvider removes by id', () => {
      const store = useConfigStore()
      const p = store.addProvider('openai')
      expect(store.config.providers).toHaveLength(1)
      store.removeProvider(p.id)
      expect(store.config.providers).toHaveLength(0)
    })

    it('updateProvider merges updates into existing provider', () => {
      const store = useConfigStore()
      const p = store.addProvider('deepseek')
      store.updateProvider(p.id, { apiKey: 'sk-test', baseURL: 'https://x' })
      const updated = store.getProvider(p.id)
      expect(updated.apiKey).toBe('sk-test')
      expect(updated.baseURL).toBe('https://x')
      expect(updated.type).toBe('deepseek') // original preserved
    })

    it('getProvider returns undefined for non-existent id', () => {
      const store = useConfigStore()
      expect(store.getProvider('nonexistent')).toBeUndefined()
    })
  })

  // ── Computed properties ──
  describe('computed state', () => {
    it('isConfigured is false when no active provider with key', () => {
      const store = useConfigStore()
      store.addProvider('anthropic')
      expect(store.isConfigured).toBe(false)
    })

    it('isConfigured is true when provider has key + baseURL', () => {
      const store = useConfigStore()
      const p = store.addProvider('anthropic')
      store.updateProvider(p.id, { apiKey: 'sk-test' })
      expect(store.isConfigured).toBe(true)
    })

    it('activeProviders returns providers with apiKey set', () => {
      const store = useConfigStore()
      const p1 = store.addProvider('anthropic')
      const p2 = store.addProvider('openai')
      // Only p1 has credentials → only p1 is "usable" (no separate isActive flag).
      store.updateProvider(p1.id, { apiKey: 'sk-test' })
      expect(store.activeProviders).toEqual([p1.id])
    })
  })

  // ── loadConfig ──
  describe('loadConfig', () => {
    it('merges saved config with defaults', async () => {
      storage.getConfig.mockResolvedValue({
        language: 'zh',
        providers: [{ id: 'p1', type: 'anthropic', apiKey: 'saved-key', baseURL: 'https://api.anthropic.com', settings: {} }],
      })
      const store = useConfigStore()
      await store.loadConfig()
      expect(store.config.language).toBe('zh')
      expect(store.config.providers).toHaveLength(1)
      expect(store.config.providers[0].apiKey).toBe('saved-key')
      // Defaults preserved for missing fields
      expect(store.config.sandboxConfig).toBeDefined()
      expect(store.config.sandboxConfig.dangerBlockList.length).toBeGreaterThan(0)
    })
  })

  // ── Language ──
  describe('language', () => {
    it('language getter returns config.language', () => {
      const store = useConfigStore()
      expect(store.language).toBe('en')
      store.config.language = 'zh'
      expect(store.language).toBe('zh')
    })
  })

  // ── PROVIDER_PRESETS ──
  describe('PROVIDER_PRESETS', () => {
    it('contains all expected provider types', () => {
      const types = Object.keys(PROVIDER_PRESETS)
      expect(types).toContain('anthropic')
      expect(types).toContain('openai')
      expect(types).toContain('deepseek')
      expect(types).toContain('google')
      expect(types).toContain('ollama')
    })

    it('each preset has required fields', () => {
      for (const [key, preset] of Object.entries(PROVIDER_PRESETS)) {
        expect(preset.name).toBeTruthy()
        expect(preset.type).toBeTruthy()
        expect(preset.auth).toBeTruthy()
        expect(typeof preset.defaultBaseURL).toBe('string')
      }
    })
  })
})

it('creates separate OpenAI API and ChatGPT plan provider types', () => {
  const store = useConfigStore()
  const plan = store.createProvider('openai_chatgpt')
  const api = store.createProvider('openai_official')
  expect(plan.type).toBe('openai_chatgpt')
  expect(api.type).toBe('openai_official')
  expect(plan.settings.authBaseURL).toBe('https://auth.openai.com')
  expect(plan.apiKey).toBe('')
  expect(plan.model).toBe('')
})

it('makes subscription available for chat without API credentials', () => {
  const store = useConfigStore()
  const p = store.addProvider('claude_subscription')
  expect(p.type).toBe('claude_subscription')
  expect(p.apiKey).toBeUndefined()
  expect(p.baseURL).toBeUndefined()
  expect(store.activeProviders).toContain(p.id)
})

describe('subscription providers', () => {
  it('carry a note instead of a price badge', () => {
    for (const type of ['claude_subscription', 'openai_chatgpt']) {
      expect(PROVIDER_PRESETS[type].freeInfo).toBeNull()
      const key = PROVIDER_PRESETS[type].copyKey
      for (const language of [en, zh]) {
        expect(language[key].name).toBeTruthy()
        expect(language[key].pickerNote).toBeTruthy()
      }
    }
    expect(en.claudeSubscription.pickerNote).toContain('Claude Code')
    expect(zh.claudeSubscription.pickerNote).toContain('Claude Code')
  })

  it('are named in the app language, including ones saved under an older name', () => {
    const store = useConfigStore()
    const saved = { type: 'openai_chatgpt', name: 'ChatGPT Plan', alias: '' }
    expect(store.getProviderDisplayName(saved)).toBe('ChatGPT subscription')
    store.config.language = 'zh'
    expect(store.getProviderDisplayName(saved)).toBe('ChatGPT 订阅')
    expect(store.getProviderDisplayName({ type: 'claude_subscription', name: 'Claude subscription' })).toBe('Claude 订阅')
  })

  it('keep an alias, and other providers keep their saved name', () => {
    const store = useConfigStore()
    store.config.language = 'zh'
    expect(store.getProviderDisplayName({ type: 'openai_chatgpt', name: 'ChatGPT Plan', alias: 'Work' })).toBe('Work')
    expect(store.getProviderDisplayName({ type: 'openai', name: 'Gateway' })).toBe('Gateway')
  })
})

