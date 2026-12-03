// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useConfigStore } from '../config'
import { useModelsStore } from '../models'

describe('external providers in the stores', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('fills in limits and prices as soon as the tool lists its models', async () => {
    window.electronAPI = {
      external: { probe: vi.fn().mockResolvedValue({ success: true, modes: [], models: [{ id: 'opus', name: 'Opus 5.5' }] }) },
      enrichModelsFromCatalog: vi.fn(async ({ providerType, models }) => ({ success: true, models: models.map(model => ({ ...model, context_length: 1000, from: providerType })) })),
      saveModelCache: vi.fn(),
    }
    const provider = useConfigStore().addProvider('claude_code')
    const models = useModelsStore()
    await models.fetchModelsForProvider(provider.id)
    expect(models.getModelsForProvider(provider.id)).toEqual([{ id: 'opus', name: 'Opus 5.5', context_length: 1000, from: 'claude_code' }])
  })

  it('can back an agent without an API key, and lists the models the tool reports', async () => {
    window.electronAPI = {
      external: { probe: vi.fn().mockResolvedValue({ success: true, modes: [], models: [{ id: 'small', name: 'Small' }] }) },
      saveModelCache: vi.fn(),
    }
    const config = useConfigStore()
    const provider = config.addProvider('codex')
    expect(provider).toMatchObject({ type: 'codex', name: 'Codex', apiKey: '', baseURL: '' })
    expect(config.activeProviders).toEqual([provider.id])
    expect(config.isConfigured).toBe(true)
    provider.settings.executablePath = 'C:/tools/codex.exe'
    const models = useModelsStore()
    await expect(models.fetchModelsForProvider(provider.id)).resolves.toBe(true)
    expect(window.electronAPI.external.probe).toHaveBeenCalledWith('codex', { executablePath: 'C:/tools/codex.exe' })
    expect(models.getModelsForProvider(provider.id)).toEqual([{ id: 'small', name: 'Small' }])
    expect(config.addProvider('claude_code')).toMatchObject({ type: 'claude_code', name: 'Claude Code' })
  })
})
