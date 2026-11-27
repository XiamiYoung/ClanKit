/**
 * Builds the knowledge bases an item declares, with the app's own chunk, embed and store pipeline,
 * and returns the knowledge.json the app reads.
 */
const path = require('path')

/** What app startup does, so the knowledge tools work whether or not an item declares a base. */
function initKnowledgeStores(paths) {
  require('../../electron/lib/localEmbedding').init(paths.MODELS_DIR, path.join(__dirname, '../../electron/models'))
  require('../../electron/lib/localVectorStore').init(paths.DATA_DIR)
}

async function buildKnowledgeBases({ definitions = [], paths }) {
  if (!definitions.length) return {}
  const localEmbedding = require('../../electron/lib/localEmbedding')
  const localVectorStore = require('../../electron/lib/localVectorStore')
  initKnowledgeStores(paths)
  if (!localEmbedding.isModelReady().ready) throw new Error('Embedding model not found in electron/models')
  const { addTextToKB } = require('../../electron/ipc/knowledge')
  for (const kb of definitions) {
    await localVectorStore.createKnowledgeBase({ id: kb.id, name: kb.name, description: kb.description || '' })
    for (const document of kb.documents) {
      const added = await addTextToKB(kb.id, document.text, document.name)
      if (!added.success) throw new Error(`Could not add ${document.name} to ${kb.id}: ${added.error}`)
    }
  }
  return { knowledgeBases: Object.fromEntries(definitions.map(kb => [kb.id, { name: kb.name, enabled: true }])) }
}

module.exports = { initKnowledgeStores, buildKnowledgeBases }
