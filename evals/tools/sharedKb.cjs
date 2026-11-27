/**
 * An eval worker runs with a throw-away data folder, but the knowledge base is built once in a shared folder.
 * The vector store is opened from the shared folder, while queryRAG reads the fulltext (BM25) index from the
 * worker's own KNOWLEDGE_DIR. Without this copy the worker has no fulltext index and retrieval silently
 * becomes vector-only, which is not what the app does.
 */
const fs = require('fs')
const path = require('path')

function copyFulltextIndex({ sharedDataDir, workerKnowledgeDir, kbId }) {
  const source = path.join(sharedDataDir, 'knowledge', kbId, 'fulltext.json')
  if (!fs.existsSync(source)) throw new Error(`Shared knowledge base has no fulltext index: ${source}`)
  const targetDir = path.join(workerKnowledgeDir, kbId)
  fs.mkdirSync(targetDir, { recursive: true })
  fs.copyFileSync(source, path.join(targetDir, 'fulltext.json'))
}

module.exports = { copyFulltextIndex }
