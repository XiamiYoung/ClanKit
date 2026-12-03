import DOMPurify from 'dompurify'

let mermaidPromise
let diagramId = 0

function loadMermaid() {
  return mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false, theme: 'default', securityLevel: 'strict',
      htmlLabels: false, suppressErrorRendering: true, fontFamily: 'Inter, sans-serif',
    })
    return mermaid
  })
}

export async function renderDocumentDiagrams(root) {
  const nodes = Array.from(root?.querySelectorAll('pre.mermaid:not([data-processed])') || [])
  if (nodes.length) await (await loadMermaid()).run({ nodes, suppressErrors: true })
}

// Keep Wiki diagrams static, with no custom CSS, embedded resources or callbacks.
function isStaticDiagram(source) {
  const header = source.split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith('%%')) || ''
  return /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|journey|mindmap)(?:\s|$)/.test(header)
    && !/%%\s*\{|@\s*\{|<\s*\/?[a-z]|(?:^|[;\n])\s*(?:style|classDef|linkStyle|click|callback)\b/i.test(source.replace(/<br\s*\/?>/gi, ''))
}

export async function renderWikiDiagrams(root, { label, failure }) {
  for (const block of root.querySelectorAll('pre.mermaid:not([data-wiki-diagram])')) {
    block.dataset.wikiDiagram = 'pending'
    const source = block.textContent.trim()
    try {
      if (!isStaticDiagram(source)) throw new Error('Unsupported static diagram syntax')
      const { svg } = await (await loadMermaid()).render(`wiki-mermaid-${++diagramId}`, source)
      if (!root.contains(block)) continue
      const image = root.ownerDocument.createElement('img')
      image.alt = label
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      const svgElement = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
      const [, , width, height] = (svgElement.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number)
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
        image.width = Math.ceil(width)
        image.height = Math.ceil(height)
      }
      const figure = root.ownerDocument.createElement('figure')
      figure.className = 'wiki-diagram'
      figure.append(image)
      block.replaceWith(figure)
    } catch {
      if (!root.contains(block)) continue
      block.dataset.wikiDiagram = 'error'
      const message = root.ownerDocument.createElement('p')
      message.className = 'wiki-diagram-error'
      message.textContent = failure
      block.before(message)
    }
  }
}

// ── Chat messages ───────────────────────────────────────────────────────────
// Chat HTML is re-rendered on every update, so diagrams are rendered once per
// source and cached; the cached image is swapped in on the next pass.
const chatDiagrams = new Map() // source -> { status: 'pending' | 'ok' | 'error', src? }

// The global marked config (obsidianMarkdown.js) emits `<pre class="mermaid">`; plain marked
// emits `<pre><code class="language-mermaid">`. Accept both.
const MERMAID_BLOCK_RE = /<pre class="mermaid">([\s\S]*?)<\/pre>|<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g

function unescapeHtml(text) {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

// Starts rendering `source` if it was not seen before. Resolves once its state is final.
function requestChatDiagram(source) {
  if (chatDiagrams.has(source)) return null
  chatDiagrams.set(source, { status: 'pending' })
  return loadMermaid()
    .then(mermaid => mermaid.render(`chat-mermaid-${++diagramId}`, source))
    .then(({ svg }) => {
      // The SVG is inlined (so its text can be selected and copied): sanitize it first.
      // Mermaid already runs in `strict` mode with plain-text labels; this is a second layer.
      const safe = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'] })
      chatDiagrams.set(source, safe ? { status: 'ok', svg: safe } : { status: 'error' })
    })
    .catch(() => { chatDiagrams.set(source, { status: 'error' }) })
}

/**
 * Replaces rendered ```mermaid blocks in sanitized chat HTML with their diagram
 * image. Blocks that are not rendered yet, or failed, stay as plain code.
 * With `render: true` unseen blocks are queued and `onRendered` fires after each.
 */
export function replaceChatDiagrams(html, { alt, enlargeLabel = '', render = false, onRendered } = {}) {
  if (!html || !html.includes('mermaid')) return html
  return html.replace(MERMAID_BLOCK_RE, (block, preBody, codeBody) => {
    const escaped = preBody ?? codeBody
    const source = unescapeHtml(escaped).trim()
    // Unrendered blocks fall back to an ordinary code block (gets the label and copy button).
    const asCode = `<pre><code class="language-mermaid">${escaped}</code></pre>`
    if (!source) return asCode
    if (render) requestChatDiagram(source)?.then(() => onRendered?.())
    const entry = chatDiagrams.get(source)
    if (entry?.status !== 'ok') return asCode
    const label = enlargeLabel.replace(/"/g, '&quot;')
    const expandIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
    return `<figure class="chat-diagram" aria-label="${alt.replace(/"/g, '&quot;')}">${entry.svg}`
      + `<button type="button" class="chat-diagram-zoom" data-action="enlarge-diagram" aria-label="${label}" title="${label}">${expandIcon}</button></figure>`
  })
}

export function resetChatDiagramsForTests() { chatDiagrams.clear() }
