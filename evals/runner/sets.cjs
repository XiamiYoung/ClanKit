/**
 * Eval suites as folders: evals/suites/<suite>/suite.json names its categories (dataset folders). Each suite keeps
 * its run records in runs/ and its dashboard snapshots in data/, so adding or removing a suite is one folder.
 * A suite marked "local" is git-ignored: its snapshots are listed in a separate, ignored index file.
 */
const fs = require('fs')
const path = require('path')

const SUITES_DIR = path.join(__dirname, '..', 'suites')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const folders = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort() : [])

function listSets(suitesDir = SUITES_DIR) {
  return folders(suitesDir)
    .filter(id => fs.existsSync(path.join(suitesDir, id, 'suite.json')))
    .map(id => ({ ...readJson(path.join(suitesDir, id, 'suite.json')), id, dir: path.join(suitesDir, id) }))
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.id.localeCompare(b.id))
}

function findSet(id, suitesDir = SUITES_DIR) {
  const sets = listSets(suitesDir)
  const set = sets.find(entry => entry.id === id)
  if (!set) throw new Error(`Unknown suite "${id}". Available: ${sets.map(entry => entry.id).join(', ') || '(none)'}`)
  return set
}

/** The suite and folder behind a category's run name (for example "golden-chat"), or null. */
function categoryOf(name, suitesDir = SUITES_DIR) {
  for (const set of listSets(suitesDir)) {
    const folder = Object.keys(set.categories || {}).find(key => set.categories[key] === name)
    if (folder) return { set, dir: path.join(set.dir, folder) }
  }
  return null
}

const readRecords = directory => (fs.existsSync(directory)
  ? fs.readdirSync(directory).filter(name => name.endsWith('.json')).map(name => readJson(path.join(directory, name))) : [])

/** Rewrites the two lists the dashboard page loads: committed suites, and the local ones on this machine. */
function writeIndex(suitesDir = SUITES_DIR) {
  const entries = listSets(suitesDir).map(({ dir, categories, ...set }) => {
    const data = path.join(dir, 'data')
    const files = fs.existsSync(data) ? fs.readdirSync(data).filter(name => name.endsWith('.js')).sort() : []
    return { ...set, files: files.map(name => `../suites/${set.id}/data/${name}`) }
  })
  for (const [name, local] of [['index.js', false], ['index.local.js', true]]) {
    const listed = entries.filter(entry => Boolean(entry.local) === local)
    const file = path.join(suitesDir, name)
    if (local && !listed.length) { fs.rmSync(file, { force: true }); continue }
    fs.writeFileSync(file, `(window.EVAL_SUITES = window.EVAL_SUITES || []).push(...${JSON.stringify(listed, null, 2)})\n`)
  }
}

module.exports = { SUITES_DIR, listSets, findSet, categoryOf, readRecords, writeIndex }

if (require.main === module) writeIndex()
