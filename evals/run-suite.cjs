/**
 * One full eval of a suite: every category once, then the results are added to the dashboard.
 *
 *   node evals/run-suite.cjs <suite> <batch> [--provider ID] [--model MODEL]
 *
 * The local Langfuse stack must be running first. LANGFUSE_URL overrides the address of the health check.
 */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { findSet } = require('./runner/sets.cjs')

const LANGFUSE_URL = process.env.LANGFUSE_URL || 'http://localhost:3000'

async function runSuite({ suite: set, batch, args, categories, snapshots, healthy, run, log }) {
  if (!batch || !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(batch)) throw new Error('Usage: node evals/run-suite.cjs <suite> <batch> [--provider ID] [--model MODEL]')
  if (snapshots.some(name => name.endsWith(`Z-${batch}.js`))) throw new Error(`Batch "${batch}" already has a dashboard snapshot; use a new name`)
  if (!(await healthy())) throw new Error('Langfuse is not reachable. Start the local Langfuse stack, then run this again')
  const failed = []
  for (const suite of categories) {
    log(`\n=== ${suite} ===`)
    if (run('runner/run.cjs', [suite, ...args], batch) !== 0) failed.push(suite)
  }
  // A partial batch would look like a complete one on the dashboard.
  if (failed.length) throw new Error(`Nothing was added to the dashboard because these categories failed: ${failed.join(', ')}. Rerun them with CLANKIT_EVAL_BATCH=${batch}, then run evals/dashboard/download.cjs ${set} ${batch}`)
  if (run('dashboard/download.cjs', [set, batch], batch) !== 0) throw new Error(`The dashboard download failed; rerun evals/dashboard/download.cjs ${set} ${batch}`)
}

async function main([id, batch, ...args]) {
  const electron = require('electron')
  const set = findSet(id)
  const data = path.join(set.dir, 'data')
  await runSuite({
    suite: set.id,
    batch,
    args,
    categories: Object.values(set.categories),
    snapshots: fs.existsSync(data) ? fs.readdirSync(data) : [],
    healthy: () => fetch(`${LANGFUSE_URL}/api/public/health`, { signal: AbortSignal.timeout(10000) }).then(response => response.ok, () => false),
    run: (script, scriptArgs, name) => spawnSync(electron, [path.join(__dirname, script), ...scriptArgs], {
      stdio: 'inherit', cwd: path.join(__dirname, '..'), env: { ...process.env, CLANKIT_EVAL_BATCH: name },
    }).status,
    log: console.log,
  })
}

module.exports = { runSuite }

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(1) })
