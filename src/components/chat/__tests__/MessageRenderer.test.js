// @vitest-environment happy-dom
/**
 * MessageRenderer Component Tests
 *
 * Layer 2 of the chat testing infrastructure: verifies that given a specific
 * message shape, the correct DOM structure is rendered. Uses shallowMount
 * to stub child components (BabylonViewer, PermissionPrompt, PlanCard).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

// ── Module mocks (before imports) ──────────────────────────────────────────

const markdownState = vi.hoisted(() => ({ real: false }))
vi.mock('marked', async (importOriginal) => {
  const original = await importOriginal()
  return { marked: {
    parse: (text, options) => markdownState.real ? original.marked.parse(text, options) : `<p>${text}</p>`,
    setOptions: vi.fn(),
    use: vi.fn(),
  } }
})
const sanitizerState = vi.hoisted(() => ({ useRealSanitizer: false }))
vi.mock('dompurify', async (importOriginal) => {
  const { default: createDOMPurify } = await importOriginal()
  return {
    default: {
      sanitize: (html) => sanitizerState.useRealSanitizer
        ? createDOMPurify(document.defaultView).sanitize(html)
        : html,
    },
  }
})
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))
// Shared mutable mock state so individual tests can flip flags
// (e.g. aidoc-dir config + probeCache hit) without re-mocking the module.
const mockState = vi.hoisted(() => ({
  docPath: '',
  probeCache: {},
  chats: [],
}))

vi.mock('../../../stores/chats', () => ({
  useChatsStore: () => ({
    activeChatId: 'c1',
    get chats() { return mockState.chats },
    clearPermissionPending: vi.fn(),
    persist: vi.fn(),
  }),
}))
vi.mock('../../../stores/config', () => ({
  useConfigStore: () => ({
    language: 'en',
    DoCPath: '',
    get config() { return { DoCPath: mockState.docPath, language: 'en' } },
  }),
}))
vi.mock('../../../stores/agents', () => ({
  useAgentsStore: () => ({
    agents: [],
    defaultSystemAgent: null,
    getAgentById: vi.fn(() => null),
  }),
}))
vi.mock('../../../stores/obsidian', () => ({
  useObsidianStore: () => ({
    openFile: vi.fn(),
    get probeCache() { return mockState.probeCache },
    probeFile: vi.fn(() => Promise.resolve(true)),
  }),
}))
// Track focus-mode enterWith calls so the chip-click test can assert it.
const focusEnterWithSpy = vi.fn()
vi.mock('../../../stores/focusMode', () => ({
  useFocusModeStore: () => ({
    enterWith: focusEnterWithSpy,
    enter: vi.fn(),
  }),
}))
vi.mock('../../../i18n/useI18n', () => ({
  useI18n: () => ({ t: (key) => key, locale: ref('en') }),
}))

// Stub window.electronAPI
vi.stubGlobal('window', {
  ...globalThis.window,
  electronAPI: {
    openFile: vi.fn(),
    showInFolder: vi.fn(),
    openExternal: vi.fn(),
    saveChat: vi.fn().mockResolvedValue(true),
    permissionResponse: vi.fn().mockResolvedValue({}),
  },
})

import MessageRenderer from '../MessageRenderer.vue'

// ── Helpers ────────────────────────────────────────────────────────────────

function mountMsg(message, extraProps = {}) {
  return shallowMount(MessageRenderer, {
    props: { message, ...extraProps },
    global: { stubs: { TokenUsageSummary: false } },
  })
}

// ── Setup ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  setActivePinia(createPinia())
  sanitizerState.useRealSanitizer = false
  markdownState.real = false
  vi.clearAllMocks()
  mockState.docPath = ''
  mockState.probeCache = {}
  mockState.chats = []
  focusEnterWithSpy.mockClear()
})

it('opens relative document links using the message chat working folder and external links in a browser', async () => {
  mockState.chats = [{ id: 'other', workingPath: 'D:/project' }]
  const content = '<a href="docs/plan.md">Plan</a> <a href="https://example.com">Website</a>'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] }, { chatId: 'other' })
  wrapper.find('[data-action="open-file"]').element.dispatchEvent(new Event('click', { bubbles: true }))
  expect(window.electronAPI.openFile).toHaveBeenCalledWith('D:\\project\\docs\\plan.md')
  wrapper.find('[data-action="open-folder"]').element.dispatchEvent(new Event('click', { bubbles: true }))
  expect(window.electronAPI.showInFolder).toHaveBeenCalledWith('D:\\project\\docs\\plan.md')
  wrapper.find('a').element.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))
  expect(window.electronAPI.openExternal).toHaveBeenCalledWith('https://example.com')
})

it('opens Codex Windows links with a native absolute path', () => {
  const content = '<a href="/D:/workspace/ClankAI/docs/plans/external-agent-passthrough.md">Plan</a>'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] }, { chatId: 'other' })
  const path = 'D:\\workspace\\ClankAI\\docs\\plans\\external-agent-passthrough.md'
  wrapper.get('.file-path-open').element.dispatchEvent(new Event('click', { bubbles: true }))
  expect(window.electronAPI.openFile).toHaveBeenCalledWith(path)
  wrapper.get('.file-path-folder').element.dispatchEvent(new Event('click', { bubbles: true }))
  expect(window.electronAPI.showInFolder).toHaveBeenCalledWith(path)
})

it('renders local Markdown image sources through the local media protocol after sanitizing', () => {
  sanitizerState.useRealSanitizer = true
  mockState.chats = [{ id: 'c1', workingPath: 'D:/project' }]
  const content = '<img alt="local" src="C:/My%20Files/a%23b.png"><img alt="relative" src="images/pic.png"><img alt="web" src="https://example.com/image.png">'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] }, { chatId: 'c1' })
  const images = wrapper.findAll('.prose-clankit img')
  expect(images.map(img => img.attributes('src'))).toEqual([
    'vault-asset:///C:/My%20Files/a%23b.png',
    'vault-asset:///D:/project/images/pic.png',
    'https://example.com/image.png',
  ])
})

it('preserves WSL image, link and file button paths', () => {
  sanitizerState.useRealSanitizer = true
  const path = '\\\\wsl$\\Ubuntu\\home\\young\\report.txt'
  const content = `<img src="file://wsl$/Ubuntu/home/young/pin.png"><a href="file://wsl$/Ubuntu/home/young/report.txt">Report</a> ${path}`
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] })
  expect(wrapper.get('.prose-clankit img').attributes('src')).toBe('vault-asset://wsl%24/Ubuntu/home/young/pin.png')
  const buttons = wrapper.findAll('.file-path-open')
  expect(buttons).toHaveLength(2)
  for (const button of buttons) {
    button.element.dispatchEvent(new Event('click', { bubbles: true }))
    expect(window.electronAPI.openFile).toHaveBeenLastCalledWith(path)
  }
  for (const button of wrapper.findAll('.file-path-folder')) {
    button.element.dispatchEvent(new Event('click', { bubbles: true }))
    expect(window.electronAPI.showInFolder).toHaveBeenLastCalledWith(path)
  }
})

it('supports the wsl.localhost alias and non-Ubuntu distributions', () => {
  sanitizerState.useRealSanitizer = true
  const content = '<img src="file://wsl.localhost/Debian/home/user/pin.png"><a href="file://wsl.localhost/Debian/home/user/report.txt">Report</a>'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] })
  expect(wrapper.get('.prose-clankit img').attributes('src')).toBe('vault-asset://wsl.localhost/Debian/home/user/pin.png')
  wrapper.get('.file-path-open').element.dispatchEvent(new Event('click', { bubbles: true }))
  expect(window.electronAPI.openFile).toHaveBeenLastCalledWith('\\\\wsl.localhost\\Debian\\home\\user\\report.txt')
})

it('keeps macOS local images and file links usable', () => {
  sanitizerState.useRealSanitizer = true
  const content = '<img src="/Users/alex/My%20Files/pin%23one.png"><a href="file:///Volumes/External%20Disk/report.txt">Report</a>'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] })
  expect(wrapper.get('.prose-clankit img').attributes('src')).toBe('vault-asset:///Users/alex/My%20Files/pin%23one.png')
  wrapper.get('.file-path-open').element.dispatchEvent(new Event('click', { bubbles: true }))
  expect(window.electronAPI.openFile).toHaveBeenLastCalledWith('/Volumes/External Disk/report.txt')
  wrapper.get('.file-path-folder').element.dispatchEvent(new Event('click', { bubbles: true }))
  expect(window.electronAPI.showInFolder).toHaveBeenLastCalledWith('/Volumes/External Disk/report.txt')
})

// ── Tests ──────────────────────────────────────────────────────────────────

it('opens and copies real Markdown file links after sanitization', async () => {
  markdownState.real = true
  sanitizerState.useRealSanitizer = true
  const content = '[Review](<D:/ObsidianVault/general/Year-End Performance Review.xlsx>)'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] })
  const path = 'D:\\ObsidianVault\\general\\Year-End Performance Review.xlsx'
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  wrapper.get('.file-link-name').element.click()
  expect(window.electronAPI.openFile).toHaveBeenCalledWith(path)
  wrapper.get('.file-path-folder').element.click()
  expect(window.electronAPI.showInFolder).toHaveBeenCalledWith(path)
  wrapper.get('.file-path-copy').element.click()
  await flushPromises()
  expect(writeText).toHaveBeenCalledWith(path)
})

it('opens file URLs containing encoded spaces', () => {
  markdownState.real = true
  sanitizerState.useRealSanitizer = true
  const content = '[Review](file:///D:/My%20Files/review.xlsx)'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] })
  wrapper.get('.file-link-name').element.click()
  expect(window.electronAPI.openFile).toHaveBeenCalledWith('D:\\My Files\\review.xlsx')
})

it('provides file actions for a plain Windows spreadsheet path', () => {
  const content = 'D:\\ObsidianVault\\general\\Year-End Performance Review.xlsx'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] })
  wrapper.get('.file-path-open').element.click()
  expect(window.electronAPI.openFile).toHaveBeenCalledWith(content)
  expect(wrapper.get('.file-path-copy').attributes('data-path')).toBe(content)
})

it('copies web links and opens them externally', async () => {
  markdownState.real = true
  sanitizerState.useRealSanitizer = true
  const content = '[Website](https://example.com/test)'
  const wrapper = mountMsg({ role: 'assistant', content, segments: [{ type: 'text', content }] })
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  wrapper.get('a').element.click()
  expect(window.electronAPI.openExternal).toHaveBeenCalledWith('https://example.com/test')
  wrapper.get('.file-path-copy').element.click()
  await flushPromises()
  expect(writeText).toHaveBeenCalledWith('https://example.com/test')
})

describe('MessageRenderer', () => {
  it('shows cached input and percentage on hover, and marks missing historical cache data', async () => {
    const modern = mountMsg({ role: 'assistant', content: 'Done', durationMs: 1000, tokenUsage: { input: 20, output: 5, cacheRead: 80, cacheWrite: 10, cacheComplete: true, roundCostUsd: 0.00123 } })
    expect(modern.find('[data-testid=token-usage]').exists()).toBe(false)
    modern.get('.usage-control').element.dispatchEvent(new Event('mouseenter'))
    await flushPromises()
    const summary = modern.get('[data-testid=token-usage]').text()
    expect(summary).toContain('chats.tokenIn100')
    expect(summary).toContain('chats.tokenUncached10')
    expect(summary).toContain('chats.tokenCached80 80%')
    expect(summary).toContain('chats.tokenCacheWrite10')
    expect(summary).toContain('chats.tokenTotal105')
    expect(summary).toContain('chats.estimatedCost$0.0012')
    expect(summary).not.toContain('?')
    expect(modern.findAll('.usage-row')).toHaveLength(7)
    modern.get('.usage-control').element.dispatchEvent(new Event('mouseleave'))
    await flushPromises()
    expect(modern.find('[data-testid=token-usage]').exists()).toBe(false)
    modern.get('.usage-button').element.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(modern.find('[data-testid=token-usage]').exists()).toBe(true)
    const partial = mountMsg({ role: 'assistant', content: 'Partial', durationMs: 1000, tokenUsage: { input: 20, output: 5, cacheRead: 80, cacheComplete: true } })
    partial.get('.usage-control').element.dispatchEvent(new Event('mouseenter'))
    await flushPromises()
    expect(partial.get('[data-testid=token-usage]').text()).toContain('chats.tokenOtherInput20')
    expect(partial.get('[data-testid=token-usage]').text()).toContain('chats.tokenNotReported')
    const unavailable = mountMsg({ role: 'assistant', content: 'New', durationMs: 1000, tokenUsage: { input: 20, output: 5, roundCostUsd: null } })
    unavailable.get('.usage-control').element.dispatchEvent(new Event('mouseenter'))
    await flushPromises()
    expect(unavailable.get('[data-testid=token-usage]').text()).toContain('chats.estimatedCostN/A')
    const legacy = mountMsg({ role: 'assistant', content: 'Old', durationMs: 1000, tokenUsage: { input: 20, output: 5 } })
    legacy.get('.usage-control').element.dispatchEvent(new Event('mouseenter'))
    await flushPromises()
    expect(legacy.get('[data-testid=token-usage]').text()).toContain('chats.tokenCacheUnknown')
    expect(legacy.get('[data-testid=token-usage]').text()).not.toContain('0%')
    expect(legacy.get('[data-testid=token-usage]').text()).not.toContain('chats.estimatedCost')
  })

  it('renders a saved local audio link as a media player', () => {
    const text = 'Done: [Download WAV](D:\\agent_dir_test\\two_second_melody.wav)'
    const wrapper = mountMsg({ role: 'assistant', content: text, segments: [{ type: 'text', content: text }] })
    const media = wrapper.getComponent({ name: 'GeneratedMedia' })
    expect(media.props('files')).toMatchObject([{ path: 'D:\\agent_dir_test\\two_second_melody.wav', mimeType: 'audio/wav' }])
    expect(wrapper.text()).toContain('Download WAV')
  })
  it('says that a tool record written as text did not run', () => {
    const wrapper = mountMsg({ role: 'assistant', content: 'done', segments: [{ type: 'text', content: 'done' }, { type: 'notice', kind: 'unexecuted_tools' }] })
    expect(wrapper.get('.msg-unexecuted-notice').text()).toContain('chats.unexecutedToolRecord')
  })

  it('previews a saved SVG and opens the resolved path even with the diff collapsed', async () => {
    sanitizerState.useRealSanitizer = true
    const path = 'D:\\chat\\golden-puppy.svg'
    const content = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>'
    const wrapper = mountMsg({
      role: 'assistant',
      segments: [
        { type: 'tool', name: 'file_operation', input: { operation: 'write', path: 'golden-puppy.svg', content },
          output: JSON.stringify({ path, text: 'Written: ' + path }) },
        { type: 'text', content: '<img src="D:/chat/golden-puppy.svg" alt="Golden puppy">' },
      ],
    })
    const preview = wrapper.get('.svg-artifact-preview')
    expect(decodeURIComponent(preview.attributes('src'))).toBe('data:image/svg+xml;charset=utf-8,' + content)
    expect(wrapper.findAll('img')).toHaveLength(1)
    expect(wrapper.find('.tool-file-header-done').exists()).toBe(false)
    window.electronAPI.openFile.mockResolvedValueOnce({ success: true })
    wrapper.get('.svg-artifact app-button-stub').element.dispatchEvent(new Event('click'))
    await flushPromises()
    expect(window.electronAPI.openFile).toHaveBeenCalledWith(path)
  })

  it('does not present an SVG artifact when saving failed', () => {
    const wrapper = mountMsg({
      role: 'assistant',
      segments: [{ type: 'tool', name: 'file_operation', input: { operation: 'write', path: 'drawing.svg' },
        output: JSON.stringify({ path: '/chat/drawing.svg', text: 'Error: Access denied', isError: true }) }],
    })
    expect(wrapper.find('.svg-artifact').exists()).toBe(false)
  })

  it('keeps thoughts folded until opened', async () => {
    const wrapper = mountMsg({ role: 'assistant', content: 'done', segments: [{ type: 'thinking', content: 'weighing options' }, { type: 'text', content: 'done' }] })
    const block = wrapper.get('.msg-thinking')
    expect(block.text()).toContain('chats.showThinking')
    expect(block.text()).not.toContain('weighing options')
    block.get('button').element.dispatchEvent(new Event('click'))
    await flushPromises()
    expect(block.text()).toContain('weighing options')
    expect(block.text()).toContain('chats.hideThinking')
  })

  it('groups separated thoughts and intermediate narration under one toggle', async () => {
    const wrapper = mountMsg({ role: 'assistant', segments: [
      { type: 'thinking', content: 'First thought' },
      { type: 'text', content: 'Checking' },
      { type: 'tool_call', name: 'tool' },
      { type: 'thinking', content: 'Second thought' },
      { type: 'text', content: 'Final reply' },
    ] })
    expect(wrapper.findAll('.msg-thinking')).toHaveLength(1)
    expect(wrapper.text()).toContain('Final reply')
    wrapper.get('.msg-thinking button').element.dispatchEvent(new Event('click'))
    await flushPromises()
    expect(wrapper.get('.msg-thinking').text()).toContain('First thought')
    expect(wrapper.get('.msg-thinking').text()).toContain('Checking')
    expect(wrapper.get('.msg-thinking').text()).toContain('Second thought')
  })

  it('says it is thinking while the latest part is a thought', () => {
    const wrapper = mountMsg({ role: 'assistant', streaming: true, content: '', segments: [{ type: 'thinking', content: 'hm' }] })
    expect(wrapper.get('.msg-thinking button').text()).toContain('chats.thinking')
  })

  // 1. Streaming with empty content — wavebar should show
  it('shows wavebar when streaming with empty content', () => {
    const wrapper = mountMsg({
      role: 'assistant',
      streaming: true,
      streamingStartedAt: Date.now(),
      content: '',
      segments: [],
    })
    expect(wrapper.findAll('.wave-bar').length).toBeGreaterThan(0)
  })

  // 2. Streaming with text content — wavebar + text
  it('shows wavebar and text when streaming with content', () => {
    const wrapper = mountMsg({
      role: 'assistant',
      streaming: true,
      streamingStartedAt: Date.now(),
      content: 'Hello world',
      segments: [{ type: 'text', content: 'Hello world' }],
    })
    expect(wrapper.findAll('.wave-bar').length).toBeGreaterThan(0)
    expect(wrapper.find('.prose-clankit').exists()).toBe(true)
  })

  // 3. Completed message — no wavebar, duration shown
  it('shows duration and no wavebar when completed', () => {
    const wrapper = mountMsg({
      role: 'assistant',
      streaming: false,
      durationMs: 2500,
      content: 'Done!',
      segments: [{ type: 'text', content: 'Done!' }],
    })
    expect(wrapper.findAll('.wave-bar').length).toBe(0)
    // Duration label should contain the i18n key
    expect(wrapper.text()).toContain('chats.cookedFor')
  })

  // 4. Tool segments — collapsible header shows segment count
  it('shows execution steps header with badge count for tool segments', () => {
    const wrapper = mountMsg({
      role: 'assistant',
      streaming: false,
      content: '',
      segments: [
        { type: 'tool', name: 'execute_shell', input: { command: 'ls' }, output: 'file.txt' },
      ],
    })
    // The collapsible "Execution steps" header should show with badge "1"
    expect(wrapper.find('.steps-header').exists()).toBe(true)
    expect(wrapper.find('.steps-badge').text()).toBe('1')
  })

  // 5. Permission pending — wavebar hidden (hasPendingPermission)
  it('hides wavebar when a permission segment is pending', () => {
    const wrapper = mountMsg({
      role: 'assistant',
      streaming: true,
      streamingStartedAt: Date.now(),
      content: '',
      segments: [
        { type: 'permission', blockId: 'b1', toolName: 'execute_shell', status: 'pending', input: {} },
      ],
    })
    // Wavebar should be hidden (hasPendingPermission = true)
    expect(wrapper.findAll('.wave-bar').length).toBe(0)
    // The steps header should show (permission counts as a process segment)
    expect(wrapper.find('.steps-header').exists()).toBe(true)
  })

  // 6. Error state — error content rendered, no wavebar
  it('renders error content without wavebar', () => {
    const wrapper = mountMsg({
      role: 'assistant',
      streaming: false,
      isError: true,
      content: 'Error: Provider rate limit exceeded',
      segments: [{ type: 'text', content: 'Error: Provider rate limit exceeded' }],
    })
    expect(wrapper.findAll('.wave-bar').length).toBe(0)
    expect(wrapper.text()).toContain('Error: Provider rate limit exceeded')
  })

  // 7. User message — user-content div rendered
  it('renders user message content', () => {
    const wrapper = mountMsg({
      role: 'user',
      content: 'Hello from user',
    })
    expect(wrapper.find('.user-content').exists()).toBe(true)
    expect(wrapper.html()).toContain('Hello from user')
  })

  // 8. User message with image attachments
  it('renders image attachments for user messages', () => {
    const wrapper = mountMsg({
      role: 'user',
      content: 'Look at this',
      attachments: [
        { type: 'image', preview: 'data:image/png;base64,ABC', name: 'test.png', id: 'img1' },
      ],
    })
    const images = wrapper.findAll('img')
    expect(images.length).toBeGreaterThan(0)
  })

  // 9. Focus-mode chip — rendered next to 📝 aidoc chip when path is under
  // the aidoc dir AND obsidian probeCache confirms it's openable.
  it('renders focus-mode chip for aidoc files and dispatches enterWith on click', async () => {
    mockState.docPath = '/aidoc'
    mockState.probeCache = { '/aidoc/notes/foo.md': true }

    const wrapper = mountMsg({
      role: 'assistant',
      streaming: false,
      content: 'Saved to /aidoc/notes/foo.md',
      segments: [{ type: 'text', content: 'Saved to /aidoc/notes/foo.md' }],
    })

    // The 📑 chip's button should be in the DOM with data-action="open-in-focus".
    const focusBtn = wrapper.find('[data-action="open-in-focus"]')
    expect(focusBtn.exists()).toBe(true)
    expect(focusBtn.classes()).toContain('file-path-focus')

    // Clicking the chip should call focusMode.enterWith with the file path
    // and the active chat id (mock returns 'c1'). Native .click() is used
    // because vue-test-utils' trigger() hits a happy-dom incompatibility for
    // these dynamically-injected button elements.
    focusBtn.element.click()
    expect(focusEnterWithSpy).toHaveBeenCalledTimes(1)
    expect(focusEnterWithSpy).toHaveBeenCalledWith({
      filePath: '/aidoc/notes/foo.md',
      fileName: 'foo.md',
      chatId: 'c1',
    })
  })

  // 10. No focus-mode chip when path is NOT under aidoc dir
  it('does NOT render focus-mode chip when file path is outside aidoc dir', () => {
    mockState.docPath = '/aidoc'
    mockState.probeCache = { '/other/foo.md': true }

    const wrapper = mountMsg({
      role: 'assistant',
      streaming: false,
      content: 'See /other/foo.md',
      segments: [{ type: 'text', content: 'See /other/foo.md' }],
    })
    expect(wrapper.find('[data-action="open-in-focus"]').exists()).toBe(false)
  })

})
