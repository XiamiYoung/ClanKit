// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AiDocIngestModal from '../AiDocIngestModal.vue'

const { useAiDocStore, modelsStore } = vi.hoisted(() => ({
  useAiDocStore: vi.fn(),
  modelsStore: { fetchModelsForProvider: vi.fn(async () => true), getModelsForProvider: vi.fn(() => []) },
}))
vi.mock('../../../stores/aidoc', () => ({ useAiDocStore }))
vi.mock('../../../stores/models', () => ({ useModelsStore: () => modelsStore }))
vi.mock('../../../i18n/useI18n', () => ({
  useI18n: () => ({ t: (key, params) => [key, ...Object.values(params || {})].join(' ') })
}))

describe('AiDocIngestModal', () => {
  let store
  let wrapper
  const open = () => {
    wrapper = mount(AiDocIngestModal, { attachTo: document.body })
    return document.body.querySelector('dialog')
  }

  beforeEach(() => {
    store = reactive({
      ingestPlan: {
        sources: [{ rel: 'kb_source/report.md', size: 1024, state: 'new' }],
        overflow: 2,
        providerReady: true,
        languages: { available: ['en', 'zh'], selected: ['en'] }
      },
      ingestLanguages: ['en'],
      ingestPlanLoading: false,
      ingesting: false,
      ingestStopping: false,
      ingestProgress: null,
      ingestResult: null,
      ingestError: '',
      ingestErrorKey: '',
      syncPercent: 0,
      cancelIngestPlan: vi.fn(),
      confirmIngest: vi.fn(),
      stopIngest: vi.fn(),
      reclassifyWikiPages: vi.fn(),
      // Mirrors the real action: the selection changes at once, the plan follows asynchronously.
      setIngestLanguages: vi.fn(languages => { store.ingestLanguages = ['en', 'zh'].filter(lang => languages.includes(lang)) })
    })
    useAiDocStore.mockReturnValue(store)
  })

  afterEach(() => wrapper?.unmount())

  it('asks Claude Code for its models when none are cached and selects the first', async () => {
    modelsStore.getModelsForProvider.mockReturnValue([{ id: 'sonnet' }, { id: 'haiku' }])
    store.ingestPlan.providers = [{ id: 'cc', name: 'Claude', type: 'claude_code', models: [] }]
    store.ingestModel = { providerId: 'cc', model: '' }
    const dialog = open()
    await vi.waitFor(() => expect(store.ingestModel.model).toBe('sonnet'))
    await nextTick()
    expect(modelsStore.fetchModelsForProvider).toHaveBeenCalledExactlyOnceWith('cc')
    expect(store.ingestPlan.providers[0].models).toEqual(['sonnet', 'haiku'])
  })

  it('refreshes Codex models even when a remembered model is already listed', async () => {
    modelsStore.fetchModelsForProvider.mockClear()
    modelsStore.getModelsForProvider.mockReturnValue([{ id: 'codex-a' }, { id: 'codex-b' }])
    store.ingestPlan.providers = [{ id: 'cx', name: 'Codex', type: 'codex', models: ['codex-a'] }]
    store.ingestModel = { providerId: 'cx', model: 'codex-a' }
    open()
    await vi.waitFor(() => expect(store.ingestPlan.providers[0].models).toEqual(['codex-a', 'codex-b']))
    expect(store.ingestModel.model).toBe('codex-a')
    expect(modelsStore.fetchModelsForProvider).toHaveBeenCalledExactlyOnceWith('cx')
  })

  it('lists source metadata and confirms only through its action', () => {
    const dialog = open()
    expect(dialog.hasAttribute('open')).toBe(true)
    expect(dialog.textContent).toContain('aidoc.ingestFiles 1')
    expect(dialog.querySelector('[role="tree"] [role="treeitem"][aria-level="2"]').textContent).toContain('report.md')
    expect(dialog.textContent).toContain('kb_source (1)')
    expect(dialog.textContent).toContain('1 KB')
    expect(dialog.textContent).toContain('aidoc.stateNew')
    expect(dialog.textContent).toContain('aidoc.ingestOverflow 2')
    dialog.click()
    expect(store.cancelIngestPlan).not.toHaveBeenCalled()
    dialog.querySelector('[data-testid="aidoc-ingest-start"]').click()
    expect(store.confirmIngest).toHaveBeenCalledExactlyOnceWith(5)
    dialog.querySelector('[data-testid="aidoc-ingest-dismiss"]').click()
    expect(store.cancelIngestPlan).toHaveBeenCalledOnce()
  })

  it('keeps the full tree and model selection available when no sources are pending', () => {
    store.ingestNothing = true
    store.ingestPlan.sources = []
    store.ingestPlan.allSources = [{ rel: 'kb_source/old.md', size: 12, state: 'ingested' }]
    store.ingestPlan.providers = [{ id: 'p', name: 'Provider', models: ['m'] }]
    store.ingestModel = { providerId: 'p', model: 'm' }
    const dialog = open()
    expect(dialog.querySelector('[data-testid="aidoc-ingest-tree"]').textContent).toContain('old.md')
    expect(dialog.querySelector('[data-testid="aidoc-ingest-provider"]').textContent).toContain('Provider')
    expect(dialog.querySelector('[data-testid="aidoc-ingest-model"]').textContent).toContain('m')
    expect(dialog.querySelector('[data-testid="aidoc-ingest-languages"]')).not.toBeNull()
    expect(dialog.querySelector('[data-testid="aidoc-ingest-batch-size"]')).not.toBeNull()
    expect(dialog.querySelector('[data-testid="aidoc-wiki-classify"]')).toBeNull()
    dialog.querySelector('[data-testid="aidoc-ingest-start"]').click()
    expect(store.confirmIngest).toHaveBeenCalledWith(5)
  })

  it('offers 5 or 10 sources per model session and uses the chosen size', () => {
    const dialog = open()
    const select = dialog.querySelector('[data-testid="aidoc-ingest-batch-size"]')
    expect(select.closest('label').textContent).toContain('aidoc.ingestBatchSizeLabel')
    expect([...select.options].map(option => option.value)).toEqual(['5', '10'])
    expect(select.value).toBe('5')
    select.value = '10'
    select.dispatchEvent(new Event('change'))
    dialog.querySelector('[data-testid="aidoc-ingest-start"]').click()
    expect(store.confirmIngest).toHaveBeenCalledExactlyOnceWith(10)
  })

  it('disables confirmation and displays the provider error', () => {
    store.ingestPlan.providerReady = false
    store.ingestPlan.providerError = 'Connection missing'
    const dialog = open()
    expect(dialog.querySelector('[data-testid="aidoc-ingest-start"]').disabled).toBe(true)
    expect(dialog.querySelector('[role="alert"]').textContent).toContain('Connection missing')
  })

  it('lists deleted sources and permits a removal-only sync without a provider', () => {
    store.ingestPlan = { sources: [], removed: ['kb_source/deleted.md'], providerReady: false }
    store.ingestLanguages = []
    const dialog = open()
    expect(dialog.textContent).toContain('aidoc.ingestMissingSources 1')
    expect(dialog.querySelector('[data-testid="aidoc-ingest-removed-sources"]').textContent).toBe('kb_source/deleted.md')
    expect(dialog.textContent).toContain('aidoc.ingestRemoveHint')
    expect(dialog.querySelector('[role="alert"]')).toBeNull()
    const start = dialog.querySelector('[data-testid="aidoc-ingest-start"]')
    expect(start.textContent).toBe('aidoc.ingestSyncChanges')
    expect(start.disabled).toBe(false)
    start.click()
    expect(store.confirmIngest).toHaveBeenCalledExactlyOnceWith(5)
  })

  it('requires a provider when deleted and new sources are in the same plan', () => {
    store.ingestPlan.removed = ['kb_source/deleted.md']
    store.ingestPlan.providerReady = false
    const dialog = open()
    expect(dialog.textContent).toContain('aidoc.ingestMissingSources 1')
    expect(dialog.querySelector('[role="alert"]').textContent).toBe('aidoc.providerMissing')
    expect(dialog.querySelector('[data-testid="aidoc-ingest-start"]').disabled).toBe(true)
  })

  it('reports deleted sources and the affected wiki pages in the result', () => {
    store.ingestPlan = null
    store.ingestResult = {
      done: [], failed: [], removed: ['kb_source/deleted.md'], deletedPages: ['wiki/old.md'], updatedPages: ['wiki/shared.md'],
    }
    const dialog = open()
    expect(dialog.textContent).toContain('aidoc.ingestRemovedSources 1')
    expect(dialog.textContent).toContain('aidoc.ingestDeletedPages 1')
    expect(dialog.textContent).toContain('aidoc.ingestUpdatedPages 1')
    expect(dialog.querySelector('[data-testid="aidoc-ingest-removed-sources"]').textContent).toBe('kb_source/deleted.md')
  })

  it('shows progress and active source details with Stop while organizing', async () => {
    const dialog = open()
    const start = dialog.querySelector('[data-testid="aidoc-ingest-start"]')
    expect(start.disabled).toBe(false)
    start.click()
    expect(store.confirmIngest).toHaveBeenCalledOnce()
    store.ingesting = true
    store.syncPercent = 33
    store.ingestProgress = {
      total: 3,
      completed: 1,
      active: [
        { index: 1, rel: 'kb_source/report.md', lang: 'en', action: 'read_source' },
        { index: 2, rel: 'kb_source/notes.md', lang: 'zh', action: 'write_wiki' },
      ],
    }
    await nextTick()
    expect(dialog.querySelector('[data-testid="aidoc-ingest-start"]')).toBeNull()
    expect(dialog.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('33')
    expect(dialog.textContent).toContain('aidoc.ingestBatchProgress 1 3 33')
    const active = [...dialog.querySelectorAll('[data-testid="aidoc-ingest-active"] li')]
    expect(active[0].textContent).toBe('kb_source/report.mdaidoc.langEnaidoc.actionReadSource')
    expect(active[1].textContent).toBe('kb_source/notes.mdaidoc.langZhaidoc.actionWriteWiki')
    const stop = dialog.querySelector('[data-testid="aidoc-ingest-stop"]')
    expect(stop.getAttribute('aria-label')).toBe('aidoc.ingestStop')
    dialog.querySelector('[data-testid="aidoc-ingest-dismiss"]').click()
    expect(store.cancelIngestPlan).toHaveBeenCalledOnce()
    expect(store.stopIngest).not.toHaveBeenCalled()
    stop.click()
    expect(store.stopIngest).toHaveBeenCalledOnce()
    store.ingestStopping = true
    await nextTick()
    expect(stop.disabled).toBe(true)
    expect(stop.getAttribute('aria-label')).toBe('aidoc.syncStopping')
    store.ingestProgress.phase = 'indexing'
    await nextTick()
    expect(dialog.textContent).toContain('aidoc.ingestIndexing')
    expect(dialog.querySelector('[data-testid="aidoc-ingest-active"]')).toBeNull()
    expect(dialog.querySelector('[data-testid="aidoc-ingest-stop"]')).toBeNull()
  })

  it('disables starting while an index update is active', () => {
    store.updating = true
    const dialog = open()
    expect(dialog.querySelector('[data-testid="aidoc-ingest-start"]').disabled).toBe(true)
  })

  it('renders the result view with a progressbar at the store percent', () => {
    store.ingestPlan = null
    store.syncPercent = 100
    store.ingestResult = { done: [{ rel: 'kb_source/a.md' }], failed: [], remaining: 0 }
    const dialog = open()
    const bar = dialog.querySelector('[role="progressbar"]')
    expect(bar.getAttribute('aria-valuenow')).toBe('100')
    expect(bar.firstElementChild.style.width).toBe('100%')
    expect(dialog.textContent).toContain('aidoc.ingestDone 1')
    dialog.querySelector('[data-testid="aidoc-ingest-dismiss"]').click()
    expect(store.cancelIngestPlan).toHaveBeenCalledOnce()
  })

  it('shows warnings, the registry_unreadable reason and the consecutive-error abort notice', () => {
    store.ingestPlan = null
    store.syncPercent = 100
    store.ingestResult = {
      done: [], remaining: 2, aborted: 'consecutive_agent_errors',
      failed: [{ rel: 'kb_source/a.md', reason: 'registry_unreadable' }],
      warnings: [{ rel: 'kb_source/b.md', step: 'index', detail: 'disk full' }],
    }
    const dialog = open()
    expect(dialog.textContent).toContain('aidoc.reasonRegistryUnreadable')
    expect(dialog.textContent).not.toContain('aidoc.reasonAgentError')
    expect(dialog.textContent).toContain('aidoc.ingestAbortedAgentErrors')
    expect(dialog.textContent).toContain('aidoc.ingestWarnings')
    expect(dialog.textContent).toContain('kb_source/b.md')
    expect(dialog.textContent).toContain('index: disk full')
    expect(dialog.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('100')
  })

  it('shows completion counts, localized failure reasons and the remaining count', () => {
    store.ingestPlan = null
    store.ingestResult = {
      done: ['kb_source/report.md'],
      failed: [{ rel: 'kb_source/scan.pdf', reason: 'scanned_pdf' }],
      stopped: true,
      overflow: 2,
      remaining: 3
    }
    const dialog = open()
    expect(dialog.textContent).toContain('aidoc.ingestDone 1')
    expect(dialog.textContent).toContain('aidoc.ingestFailed 1')
    expect(dialog.textContent).toContain('kb_source/scan.pdf')
    expect(dialog.textContent).toContain('aidoc.reasonScannedPdf')
    expect(dialog.textContent).toContain('aidoc.ingestStopped')
    expect(dialog.textContent).toContain('aidoc.ingestRemaining 3')
    expect(dialog.textContent).toContain('common.close')
  })

  it('maps every failure reason to its own text and hides a zero remaining count', () => {
    store.ingestPlan = null
    const reasons = ['unsupported', 'no_pages', 'read_failed', 'record_failed']
    store.ingestResult = {
      done: [], stopped: false, overflow: 0, remaining: 0,
      failed: reasons.map(reason => ({ rel: `kb_source/${reason}.md`, reason })),
    }
    const dialog = open()
    for (const key of ['reasonUnsupported', 'reasonNoPages', 'reasonReadFailed', 'reasonRecordFailed']) {
      expect(dialog.textContent).toContain(`aidoc.${key}`)
    }
    expect(dialog.textContent).not.toContain('aidoc.reasonAgentError')
    expect(dialog.textContent).not.toContain('aidoc.ingestRemaining')
  })

  it('shows the index error after completion', () => {
    store.ingestPlan = null
    store.ingestResult = { done: [], failed: [], remaining: 0, indexError: 'disk full' }
    const dialog = open()
    const alert = dialog.querySelector('[role="alert"]')
    expect(alert.textContent).toContain('aidoc.ingestIndexError')
    expect(alert.textContent).toContain('disk full')
  })

  describe('wiki languages', () => {
    const box = (dialog, lang) => dialog.querySelector(`[data-testid="aidoc-ingest-language-${lang}"]`)
    const toggle = async (input, checked) => {
      input.checked = checked
      input.dispatchEvent(new Event('change'))
      await nextTick()
    }

    it('offers both languages with the plan selection checked and the hint visible', () => {
      const dialog = open()
      const group = dialog.querySelector('[data-testid="aidoc-ingest-languages"]')
      expect(group.tagName).toBe('FIELDSET')
      expect(group.querySelector('legend').textContent).toBe('aidoc.ingestLanguagesLabel')
      expect([...group.querySelectorAll('label')].map(label => label.textContent.trim())).toEqual(['aidoc.langEn', 'aidoc.langZh'])
      expect(box(dialog, 'en').checked).toBe(true)
      expect(box(dialog, 'zh').checked).toBe(false)
      expect(dialog.querySelector('[data-testid="aidoc-ingest-languages-hint"]').textContent).toBe('aidoc.ingestLanguagesHint')
    })

    it('shows the second language as the default when it is the selected one', () => {
      store.ingestLanguages = ['zh']
      const dialog = open()
      expect(box(dialog, 'en').checked).toBe(false)
      expect(box(dialog, 'zh').checked).toBe(true)
    })

    it('lets the user check both languages and sends the selection to the store', async () => {
      const dialog = open()
      await toggle(box(dialog, 'zh'), true)
      expect(store.setIngestLanguages).toHaveBeenCalledExactlyOnceWith(['en', 'zh'])
      expect(box(dialog, 'en').checked).toBe(true)
      expect(box(dialog, 'zh').checked).toBe(true)
      expect(box(dialog, 'en').disabled).toBe(false)
      expect(box(dialog, 'zh').disabled).toBe(false)
    })

    it('lets the user switch to the other language alone', async () => {
      const dialog = open()
      await toggle(box(dialog, 'zh'), true)
      await toggle(box(dialog, 'en'), false)
      expect(store.setIngestLanguages).toHaveBeenLastCalledWith(['zh'])
      expect(box(dialog, 'en').checked).toBe(false)
      expect(box(dialog, 'zh').checked).toBe(true)
    })

    it('disables the last checked language and ignores an attempt to uncheck it', async () => {
      const dialog = open()
      const only = box(dialog, 'en')
      expect(only.disabled).toBe(true)
      expect(box(dialog, 'zh').disabled).toBe(false)
      // A keyboard or scripted change that slips past the disabled state must be a no-op.
      await toggle(only, false)
      expect(store.setIngestLanguages).not.toHaveBeenCalled()
      expect(store.ingestLanguages).toEqual(['en'])
      expect(only.checked).toBe(true)
    })

    it('disables Start for an empty selection or while the plan is recomputed', async () => {
      const dialog = open()
      const start = dialog.querySelector('[data-testid="aidoc-ingest-start"]')
      expect(start.disabled).toBe(false)
      store.ingestPlanLoading = true
      await nextTick()
      expect(start.disabled).toBe(true)
      store.ingestPlanLoading = false
      store.ingestLanguages = []
      await nextTick()
      expect(start.disabled).toBe(true)
      start.click()
      expect(store.confirmIngest).not.toHaveBeenCalled()
    })

    it('allows classification when no source has work for the selection', async () => {
      store.ingestPlan.sources = []
      const dialog = open()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-start"]').disabled).toBe(false)
      expect(dialog.textContent).toContain('aidoc.ingestFiles 0')
    })

    it('keeps language and batch settings visible but disabled while ingesting', async () => {
      const dialog = open()
      store.ingesting = true
      await nextTick()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-languages"]').disabled).toBe(true)
      expect(dialog.querySelector('[data-testid="aidoc-ingest-batch-size"]').disabled).toBe(true)
    })

    it('keeps settings visible in the result view and names the language of each failure', () => {
      store.ingestPlan = null
      store.ingestResult = {
        done: [], remaining: 0,
        failed: [
          { rel: 'kb_source/a.md', lang: 'en', reason: 'agent_error' },
          { rel: 'kb_source/a.md', lang: 'zh', reason: 'agent_error' },
        ],
      }
      const dialog = open()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-languages"]')).not.toBeNull()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-batch-size"]')).not.toBeNull()
      expect([...dialog.querySelectorAll('[data-testid="aidoc-ingest-failure-language"]')].map(el => el.textContent))
        .toEqual(['aidoc.langEn', 'aidoc.langZh'])
    })
  })

  describe('model selection', () => {
    beforeEach(() => {
      store.ingestPlan.providers = [
        { id: 'p1', name: 'Provider One', models: ['m1', 'm2'] },
        { id: 'p2', name: 'Provider Two', models: ['n1', 'n2'] },
      ]
      store.ingestPlan.selected = { providerId: 'p1', model: 'm2' }
      store.ingestModel = { providerId: 'p1', model: 'm2' }
      store.runSync = vi.fn()
    })

    it('renders the selected provider and model', () => {
      const dialog = open()
      const select = dialog.querySelector('[data-testid="aidoc-ingest-provider"]')
      const input = dialog.querySelector('[data-testid="aidoc-ingest-model"]')
      expect(select.textContent).toContain('Provider One')
      expect(input.textContent).toContain('m2')
      expect(dialog.textContent).toContain('aidoc.ingestModelHint')
    })

    it('resets the model on provider change unless it is the remembered provider', async () => {
      const dialog = open()
      const select = dialog.querySelector('[data-testid="aidoc-ingest-provider"]')
      select.querySelector('button').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await nextTick()
      select.querySelector('input').dispatchEvent(new Event('focus'))
      await nextTick()
      select.querySelectorAll('.combo-option')[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await nextTick()
      expect(store.ingestModel).toEqual({ providerId: 'p2', model: 'n1' })
      select.querySelector('button').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await nextTick()
      select.querySelector('input').dispatchEvent(new Event('focus'))
      await nextTick()
      select.querySelectorAll('.combo-option')[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await nextTick()
      expect(store.ingestModel).toEqual({ providerId: 'p1', model: 'm2' })
    })

    it('filters models without selecting typed text and disables controls while ingesting', async () => {
      const dialog = open()
      const model = dialog.querySelector('[data-testid="aidoc-ingest-model"]')
      model.querySelector('button').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await nextTick()
      const input = model.querySelector('input')
      input.value = 'brand-new'
      input.dispatchEvent(new Event('input'))
      expect(store.ingestModel.model).toBe('')
      store.ingesting = true
      await nextTick()
      expect(model.querySelector('input').disabled).toBe(true)
      expect(dialog.querySelector('[data-testid="aidoc-ingest-provider"] button').disabled).toBe(true)
    })

    it('disables start when the model is empty', async () => {
      store.ingestModel.model = ' '
      const dialog = open()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-start"]').disabled).toBe(true)
    })

    it('shows the model hint and keeps the controls enabled with a retry after a model 404', () => {
      store.ingestResult = {
        done: [], remaining: 1, failed: [{ rel: 'kb_source/a.md', reason: 'agent_error', detail: '404 Model not exist.' }],
      }
      const dialog = open()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-model-hint"]').textContent).toContain('aidoc.ingestModelErrorHint')
      expect(dialog.querySelector('[data-testid="aidoc-ingest-model"] button').disabled).toBe(false)
      dialog.querySelector('[data-testid="aidoc-ingest-retry"]').click()
      expect(store.runSync).toHaveBeenCalledOnce()
    })

    it('shows no model hint for unrelated failures', () => {
      store.ingestResult = { done: [], remaining: 0, failed: [{ rel: 'kb_source/a.md', reason: 'agent_error', detail: 'timeout' }] }
      const dialog = open()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-model-hint"]')).toBeNull()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-model"]')).not.toBeNull()
    })
  })

  describe('model source caption', () => {
    beforeEach(() => {
      store.ingestPlan.providers = [{ id: 'p1', name: 'Provider One', models: ['m1', 'm2'] }]
      store.ingestPlan.selected = { providerId: 'p1', model: 'm1' }
      store.ingestModel = { providerId: 'p1', model: 'm1' }
    })

    it.each([
      ['remembered', 'aidoc.ingestModelSourceRemembered'],
      ['utility', 'aidoc.ingestModelSourceUtility'],
      ['default', 'aidoc.ingestModelSourceDefault'],
    ])('explains a %s selection', (source, key) => {
      store.ingestPlan.selectedSource = source
      const dialog = open()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-model-source"]').textContent).toBe(key)
    })

    it('hides the caption once the user changes the model', async () => {
      store.ingestPlan.selectedSource = 'utility'
      const dialog = open()
      store.ingestModel.model = 'm2'
      await nextTick()
      expect(dialog.querySelector('[data-testid="aidoc-ingest-model-source"]')).toBeNull()
    })
  })

  describe('source tree', () => {
    beforeEach(() => {
      const file = rel => ({ rel: `kb_source/${rel}`, size: 2048, state: 'updated' })
      store.ingestPlan.sources = [
        file('top.md'), file('01-AI Foundations/a.md'), file('01-AI Foundations/b.md'),
        file('01-AI Foundations/deep/c.md'), file('02-Other/d.md'),
      ]
    })
    const item = (dialog, text) => [...dialog.querySelectorAll('[role="treeitem"]')]
      .find(el => el.querySelector('.tree-name').textContent === text)
    const key = (el, name) => el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))

    it('expands only the root and renders collapsed subtrees lazily', () => {
      const dialog = open()
      const root = item(dialog, 'kb_source (5)')
      expect(root.getAttribute('aria-expanded')).toBe('true')
      expect(root.getAttribute('aria-level')).toBe('1')
      const folder = item(dialog, '01-AI Foundations (3)')
      expect(folder.getAttribute('aria-expanded')).toBe('false')
      expect(folder.getAttribute('aria-level')).toBe('2')
      expect(item(dialog, '02-Other (1)')).toBeTruthy()
      expect(item(dialog, 'top.md')).toBeTruthy()
      expect(item(dialog, 'a.md')).toBeUndefined()
      expect(dialog.querySelector('[role="tree"]')).not.toBeNull()
      expect(dialog.textContent).not.toContain('deep')
    })

    it('shows recursive counts after folder names and children once expanded', async () => {
      const dialog = open()
      dialog.querySelector('[aria-label="aidoc.ingestTreeExpand 01-AI Foundations"]').click()
      await nextTick()
      expect(item(dialog, '01-AI Foundations (3)').getAttribute('aria-expanded')).toBe('true')
      expect(item(dialog, 'a.md').getAttribute('aria-level')).toBe('3')
      const deep = item(dialog, 'deep (1)')
      expect(deep.getAttribute('aria-expanded')).toBe('false')
      expect(item(dialog, 'c.md')).toBeUndefined()
      expect(dialog.querySelector('[aria-label="aidoc.ingestTreeCollapse 01-AI Foundations"]')).not.toBeNull()
    })

    it('supports keyboard expand, collapse and navigation', async () => {
      const dialog = open()
      const folder = item(dialog, '01-AI Foundations (3)')
      folder.focus()
      key(folder, 'ArrowRight')
      await nextTick()
      expect(folder.getAttribute('aria-expanded')).toBe('true')
      key(folder, 'ArrowRight')
      await nextTick()
      expect(document.activeElement).toBe(item(dialog, 'deep (1)'))
      key(document.activeElement, 'ArrowDown')
      expect(document.activeElement).toBe(item(dialog, 'a.md'))
      key(document.activeElement, 'ArrowUp')
      expect(document.activeElement).toBe(item(dialog, 'deep (1)'))
      key(document.activeElement, 'ArrowLeft')
      expect(document.activeElement).toBe(folder)
      key(folder, 'ArrowLeft')
      await nextTick()
      expect(folder.getAttribute('aria-expanded')).toBe('false')
      key(folder, 'Enter')
      await nextTick()
      expect(folder.getAttribute('aria-expanded')).toBe('true')
      key(folder, ' ')
      await nextTick()
      expect(folder.getAttribute('aria-expanded')).toBe('false')
    })

    it('keeps confirming the same plan without per-file selection', () => {
      const dialog = open()
      expect(dialog.querySelector('[role="tree"] input[type="checkbox"]')).toBeNull()
      dialog.querySelector('[data-testid="aidoc-ingest-start"]').click()
      expect(store.confirmIngest).toHaveBeenCalledExactlyOnceWith(5)
    })
  })

  it('ignores a backdrop click and dismisses on Escape without stopping', () => {
    store.ingesting = true
    const dialog = open()
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(store.cancelIngestPlan).not.toHaveBeenCalled()
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(store.cancelIngestPlan).toHaveBeenCalledOnce()
    expect(store.stopIngest).not.toHaveBeenCalled()
  })
})
