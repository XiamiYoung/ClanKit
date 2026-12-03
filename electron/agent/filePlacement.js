const fs = require('fs')
const path = require('path')
const { AIDOC_FOLDERS, resolveAiDocRoot } = require('../lib/aidocLayout')

function buildFilePlacement(config, wikiOverview = '') {
  const dataPath = config.dataPath || require('../lib/dataStore').paths().DATA_DIR
  const artifactPath = config.artifactPath || config.artyfactPath || path.join(dataPath, 'artifact')
  const priority = 'Explicit user destinations and changes to existing project files take precedence over default output locations, subject to any protected AI Doc folders listed below. The chat working folder is the project and context root, not the default location for temporary files. Classify outputs by purpose, not file extension.'
  if (config.aiDocEnabled === false) {
    return `FILE PLACEMENT:\n- ${priority}\n- ARTIFACT PATH: ${artifactPath}. Every generated file (documents, scripts, intermediate files, exports, binary output) goes here by default. Do not use the system temp directory as their default location. Give scripts absolute output paths.`
  }
  const aidocPath = resolveAiDocRoot({ ...config, dataPath })
  let subfolders = []
  try {
    subfolders = fs.readdirSync(path.join(aidocPath, AIDOC_FOLDERS.GENERAL), { withFileTypes: true })
      .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  } catch {}
  const list = subfolders.length ? subfolders.map(name => `  - ${name}/`).join('\n') : '  (no subfolders yet — create as needed)'
  return `FILE PLACEMENT:\n- ${priority}\n- AI DOC PATH: ${aidocPath}. Readable documents the user asks for (md, docx, pdf, pptx, txt, xlsx, csv, html, reports, notes) go to ${path.join(aidocPath, AIDOC_FOLDERS.GENERAL)} by default. Current subfolders (reuse one or create a new one):\n${list}\n- ${AIDOC_FOLDERS.KB_SOURCE}/ holds the user's source files and ${AIDOC_FOLDERS.WIKI}/ holds maintained knowledge pages. NEVER write into ${AIDOC_FOLDERS.KB_SOURCE}/ or ${AIDOC_FOLDERS.WIKI}/ — never edit, move or delete anything there.\n${wikiOverview}- ARTIFACT PATH: ${artifactPath}. Scripts, intermediate files, exports, data dumps and binary output go here by default, even a script that only helps produce a document. Do not use the system temp directory as their default location. Give scripts absolute output paths.`
}

module.exports = { buildFilePlacement }
