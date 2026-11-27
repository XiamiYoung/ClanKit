/**
 * Evidence-span gold labels for retrieval evals.
 *
 * Chunk ids in ClanKit change on every rebuild (they contain Date.now()), so "which chunk is correct" cannot be a
 * stored id. Instead a question lists evidence spans: short quotes from the source docs that a retrieved chunk must
 * contain. A span survives re-chunking and edits to unrelated text, and it can be validated against the docs.
 *
 * Item format (expectedOutput):
 *   evidence:    [{ doc: "a.md", span: "exact quote" }]   spans a good retrieval must surface
 *   absentTerms: ["dark mode"]                            terms NO doc may contain (questions the docs do not cover)
 * An item with metadata.category "rag-multi" must have its spans in different chunks (the answer needs several).
 */

/**
 * Same chunking ClanKit applies to knowledge-base text. Ported from electron/ipc/knowledge.js _chunkText, which is
 * not exported; evidence.test.js cuts the real function out of that file and compares outputs, so drift is caught.
 */
function chunkText(content) {
  const MAX_CHUNK = 1000
  const HARD_CHUNK_CAP = 3000
  const OVERLAP = 100
  const chunks = []
  const paragraphs = content.split(/\n\n+/)
  let currentChunk = ''

  for (const para of paragraphs) {
    const pieces = []
    for (let pi = 0; pi < para.length; pi += HARD_CHUNK_CAP) {
      pieces.push(para.slice(pi, pi + HARD_CHUNK_CAP))
    }
    for (const piece of pieces) {
      if ((currentChunk + piece).length > MAX_CHUNK) {
        if (currentChunk.trim()) chunks.push(currentChunk.trim())
        const overlap = currentChunk.length > OVERLAP ? currentChunk.slice(-OVERLAP) : ''
        currentChunk = overlap + piece
      } else {
        currentChunk += (currentChunk ? '\n\n' : '') + piece
      }
    }
  }
  if (currentChunk.trim()) chunks.push(currentChunk.trim())
  return chunks
}

const squash = text => String(text).replace(/\s+/g, ' ').trim()

/** Share of spans found in at least one retrieved chunk (whitespace-insensitive). Empty span list counts as 1. */
function evidenceRecall(spans, retrievedTexts) {
  if (!spans.length) return 1
  const texts = retrievedTexts.map(squash)
  const found = spans.filter(span => texts.some(text => text.includes(squash(span))))
  return found.length / spans.length
}

/** 1 / rank of the first retrieved chunk that holds any span; 0 when none does. */
function evidenceRR(spans, retrievedTexts) {
  const texts = retrievedTexts.map(squash)
  const index = texts.findIndex(text => spans.some(span => text.includes(squash(span))))
  return index === -1 ? 0 : 1 / (index + 1)
}

/**
 * Check every item's evidence against the docs ({ "a.md": "text" }). Returns rows (where each span was found,
 * as chunk ids "doc#index") and problems (each with itemId and message). An empty problems list means the gold
 * labels are consistent with what the knowledge base will actually hold.
 */
function validateEvidence(items, docs) {
  const chunksByDoc = Object.fromEntries(Object.entries(docs).map(([name, text]) => [name, chunkText(text).map(squash)]))
  const rows = []
  const problems = []
  const problem = (itemId, message) => problems.push({ itemId, message })

  for (const item of items) {
    const expected = item.expectedOutput || {}
    const spanRows = []
    for (const { doc, span } of expected.evidence || []) {
      const chunks = chunksByDoc[doc]
      if (!chunks) { problem(item.id, `unknown document "${doc}"`); continue }
      const chunkIds = chunks.flatMap((chunk, index) => (chunk.includes(squash(span)) ? [`${doc}#${index}`] : []))
      if (!chunkIds.length) problem(item.id, `span not found in any chunk of ${doc}: "${String(span).slice(0, 60)}"`)
      spanRows.push({ doc, span, chunkIds })
    }
    if (item.metadata?.category === 'rag-multi') {
      // A span's identity is the FIRST chunk holding it: the 100-char overlap can copy a span into the next chunk,
      // and that copy is the same passage, not a second source.
      const firstChunks = spanRows.filter(row => row.chunkIds.length).map(row => row.chunkIds[0])
      if (spanRows.length < 2) problem(item.id, 'a rag-multi item needs at least two evidence spans')
      else if (new Set(firstChunks).size < firstChunks.length) problem(item.id, 'spans must be in different chunks for a rag-multi item')
    }
    for (const term of expected.absentTerms || []) {
      const holder = Object.entries(docs).find(([, text]) => text.toLowerCase().includes(String(term).toLowerCase()))
      if (holder) problem(item.id, `absent term "${term}" appears in ${holder[0]}`)
    }
    rows.push({ itemId: item.id, spans: spanRows })
  }
  return { rows, problems }
}

module.exports = { chunkText, validateEvidence, evidenceRecall, evidenceRR }
