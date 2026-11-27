/**
 * Worker hook for the support suite (called by runner/agentWorker.cjs before the agent runs).
 *
 * It reproduces what ClanKit does for a chat with a knowledge-base agent:
 *   1. build a knowledge base from policies/*.md with ClanKit's own pipeline (chunk -> embed -> store)
 *   2. retrieve with ClanKit's own queryRAG (hybrid vector + keyword search, top k)
 *   3. hand the matches to the agent as ragContext, with the support persona from agent-prompt.md
 * and records which policies were retrieved so the evaluator can score retrieval.
 *
 * The knowledge base is built once per run by prepareSuite (the runner starts that before the experiment);
 * each worker only opens it and queries. The embedding model is NOT in the throw-away data folders, so we
 * point the embedder at the real model folders (the downloaded one and the one bundled in the repo).
 */
const fs = require('fs')
const path = require('path')
const { RETRIEVAL_K, docIdFromName } = require('./scoring.cjs')
const { copyFulltextIndex } = require('../../tools/sharedKb.cjs')

const KB_ID = 'support-policies'
const POLICY_DIR = path.join(__dirname, 'policies')

// The support agent answers from policies only: no tools. (Built-in loop tools such as plans stay.)
const EXCLUDED_TOOLS = [
  'execute_shell', 'file_operation', 'todo_manager', 'update_memory', 'read_memory',
  'fetch_newsfeed', 'knowledge_manage', 'web_fetch', 'search_chat_history', 'analyze_agent_history',
]

function openEmbeddingAndStore({ dataDir, realPaths }) {
  const localEmbedding = require('../../../electron/lib/localEmbedding')
  const localVectorStore = require('../../../electron/lib/localVectorStore')
  localEmbedding.init(realPaths.MODELS_DIR, path.join(__dirname, '../../../electron/models'))
  localVectorStore.init(dataDir)
  const ready = localEmbedding.isModelReady()
  if (!ready.ready) throw new Error(`Embedding model not available (looked in ${realPaths.MODELS_DIR} and electron/models)`)
  return localVectorStore
}

async function buildKnowledgeBase({ dataDir, realPaths }) {
  const localVectorStore = openEmbeddingAndStore({ dataDir, realPaths })
  const { addTextToKB } = require('../../../electron/ipc/knowledge')
  await localVectorStore.createKnowledgeBase({ id: KB_ID, name: 'BoardCraft policies', description: 'Eval knowledge base' })
  for (const file of fs.readdirSync(POLICY_DIR).filter(name => name.endsWith('.md')).sort()) {
    const result = await addTextToKB(KB_ID, fs.readFileSync(path.join(POLICY_DIR, file), 'utf8'), file)
    if (!result.success) throw new Error(`Could not add ${file} to the knowledge base: ${result.error}`)
  }
}

// Called once by the runner before the experiment (in its own isolated process). The policies are the same
// for every question, so the knowledge base is built here a single time and only read by the workers.
async function prepareSuite({ paths, realPaths }) {
  await buildKnowledgeBase({ dataDir: paths.DATA_DIR, realPaths })
  return { sharedDataDir: paths.DATA_DIR }
}

async function prepareRun({ item, paths, realPaths, sharedDataDir }) {
  if (sharedDataDir) { // read-only reuse
    openEmbeddingAndStore({ dataDir: sharedDataDir, realPaths })
    copyFulltextIndex({ sharedDataDir, workerKnowledgeDir: paths.KNOWLEDGE_DIR, kbId: KB_ID })
  } else await buildKnowledgeBase({ dataDir: paths.DATA_DIR, realPaths }) // worker started without the runner's shared step
  const { queryRAG } = require('../../../electron/ipc/knowledge')

  // Same call the app makes before every message (electron/ipc/agent.js queryRagContext).
  const result = await queryRAG({ query: item.input.prompt, knowledgeBaseId: KB_ID, topK: RETRIEVAL_K })
  const retrieval = result.success
    ? { k: RETRIEVAL_K, docs: result.matches.map(match => ({ docId: docIdFromName(match.documentName), documentName: match.documentName, score: match.score })) }
    : { k: RETRIEVAL_K, docs: [], error: result.error || 'queryRAG failed' }

  return {
    // 'chat' is the app's default chat mode. ('productivity' nudges the model to call submit_plan, which waits for approval.)
    configPatch: { excludedToolNames: EXCLUDED_TOOLS, mode: 'chat' },
    prompt: item.input.prompt,
    agentPrompts: {
      systemAgentName: 'BoardCraft Support',
      systemAgentDescription: 'Customer support agent for the fictional BoardCraft SaaS. Answers only from the policy knowledge base.',
      systemAgentPrompt: fs.readFileSync(path.join(__dirname, 'agent-prompt.md'), 'utf8').trim(),
    },
    ragContext: result.success ? result.matches : null,
    allowAnyTool: true, // record any tool call instead of aborting the run
    output: { retrieval },
  }
}

module.exports = { prepareSuite, prepareRun, EXCLUDED_TOOLS, KB_ID }
