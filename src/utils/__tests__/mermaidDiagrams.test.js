// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWikiDiagrams, replaceChatDiagrams, resetChatDiagramsForTests } from '../mermaidDiagrams'

const { render } = vi.hoisted(() => ({ render: vi.fn() }))
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render } }))

const messages = { label: 'Diagram', failure: 'Cannot render diagram' }
function markdownBlock(root, source) {
  const block = document.createElement('pre')
  block.className = 'mermaid'
  block.textContent = source
  root.append(block)
  return block
}

beforeEach(() => render.mockReset().mockResolvedValue({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' }))

describe('Wiki diagrams', () => {
  it('shows an individual failure with its original code and still renders the next diagram', async () => {
    const root = document.createElement('div')
    const invalid = markdownBlock(root, 'flowchart TD\nNot valid')
    markdownBlock(root, '%% A comment\nflowchart TD\nA --> B')
    render.mockRejectedValueOnce(new Error('Parse error'))

    await renderWikiDiagrams(root, messages)

    expect(invalid.textContent).toBe('flowchart TD\nNot valid')
    expect(root.querySelector('.wiki-diagram-error').textContent).toBe(messages.failure)
    expect(root.querySelector('figure img').getAttribute('alt')).toBe(messages.label)
    expect(root.querySelector('figure img').getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
  })

  it.each([
    '%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\nA --> B',
    'flowchart TD\nA@{ img: "https://example.invalid/file.png" }',
    'flowchart TD\nA --> B\nstyle A fill:url(https://example.invalid/file.svg)',
  ])('keeps resource-capable syntax as source and skips Mermaid rendering', async source => {
    const root = document.createElement('div')
    const block = markdownBlock(root, source)
    await renderWikiDiagrams(root, messages)
    expect(render).not.toHaveBeenCalled()
    expect(block.dataset.wikiDiagram).toBe('error')
    expect(block.textContent).toBe(source)
  })
})

describe('Chat diagrams', () => {
  const block = source => `<pre><code class="language-mermaid">${source.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`
  const opts = { alt: 'Diagram' }
  const validSource = 'flowchart TD\nA --> B'
  beforeEach(() => resetChatDiagramsForTests())

  it('keeps the code block until the diagram is rendered, then inlines a sanitized SVG with selectable text', async () => {
    render.mockResolvedValueOnce({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><style>.a{fill:red}</style><text onclick="alert(1)">用户</text></svg>' })
    const html = block(validSource)
    const onRendered = vi.fn()
    expect(replaceChatDiagrams(html, { ...opts, render: true, onRendered })).toBe(html)
    await vi.waitFor(() => expect(onRendered).toHaveBeenCalledTimes(1))
    expect(render).toHaveBeenCalledWith(expect.stringMatching(/^chat-mermaid-/), validSource)
    const out = replaceChatDiagrams(html, opts)
    expect(out).toContain('<figure class="chat-diagram" aria-label="Diagram"><svg')
    // happy-dom cannot parse SVG children reliably, so text/style survival was checked in a real browser.
    expect(out).not.toMatch(/<script|onclick|<img/)
    expect(out).not.toContain('language-mermaid')
  })

  it('adds an enlarge button with the given label to a rendered diagram', async () => {
    const html = block(validSource)
    const onRendered = vi.fn()
    replaceChatDiagrams(html, { ...opts, render: true, onRendered })
    await vi.waitFor(() => expect(onRendered).toHaveBeenCalled())
    const out = replaceChatDiagrams(html, { ...opts, enlargeLabel: 'Enlarge "diagram"' })
    expect(out).toContain('class="chat-diagram-zoom" data-action="enlarge-diagram" aria-label="Enlarge &quot;diagram&quot;"')
  })

  it('does not render while streaming and renders each source only once', async () => {
    const html = block(validSource)
    replaceChatDiagrams(html, opts)
    expect(render).not.toHaveBeenCalled()
    const onRendered = vi.fn()
    replaceChatDiagrams(html, { ...opts, render: true, onRendered })
    replaceChatDiagrams(html, { ...opts, render: true, onRendered })
    await vi.waitFor(() => expect(onRendered).toHaveBeenCalled())
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('leaves the original code in place when the diagram is invalid', async () => {
    render.mockRejectedValueOnce(new Error('Parse error'))
    const html = block('flowchart TD\nNot valid <<')
    const onRendered = vi.fn()
    replaceChatDiagrams(html, { ...opts, render: true, onRendered })
    await vi.waitFor(() => expect(onRendered).toHaveBeenCalled())
    expect(replaceChatDiagrams(html, opts)).toBe(html)
  })

  it('handles the <pre class="mermaid"> markup produced by the app-wide marked config', async () => {
    const html = `<pre class="mermaid">${validSource.replace(/>/g, '&gt;')}</pre>`
    const onRendered = vi.fn()
    expect(replaceChatDiagrams(html, { ...opts, render: true, onRendered }))
      .toBe(`<pre><code class="language-mermaid">${validSource.replace(/>/g, '&gt;')}</code></pre>`)
    await vi.waitFor(() => expect(onRendered).toHaveBeenCalledTimes(1))
    expect(render).toHaveBeenCalledWith(expect.any(String), validSource)
    expect(replaceChatDiagrams(html, opts)).toContain('<figure class="chat-diagram"')
  })

  it('ignores other code blocks', () => {
    const html = '<pre><code class="language-js">const a = 1</code></pre>'
    expect(replaceChatDiagrams(html, { ...opts, render: true })).toBe(html)
    expect(render).not.toHaveBeenCalled()
  })
})
