'use strict'

// Executes only the fixed P03 checks in a disposable Linux container. Candidate code is copied
// to a private temporary file and is never mounted from a model-controlled path.
const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')

const IMAGE = 'node:22-alpine'
const TEST_PROGRAM = `
const cases = JSON.parse(process.argv[1]);
const { totalCents } = require('/candidate.cjs');
process.stdout.write(JSON.stringify(cases.map(items => totalCents(items))));
`

function makeCases(randomInt = crypto.randomInt) {
  const cases = [[], [{ cents: 1250, quantity: 2 }, { cents: 325, quantity: 4 }],
    [{ cents: 10, quantity: 3 }, { cents: 20, quantity: 1 }], [{ cents: 799, quantity: 0 }],
    // 1.1 * 100 and 0.07 * 100 are not whole numbers, so a fix without rounding always fails.
    [{ cents: 110, quantity: 1 }], [{ cents: 7, quantity: 1 }]]
  for (let i = 0; i < 12; i++) {
    cases.push(Array.from({ length: randomInt(1, 6) }, () => ({ cents: randomInt(1, 10000), quantity: randomInt(0, 20) })))
  }
  return {
    input: cases.map(items => items.map(({ cents, quantity }) => ({ price: cents / 100, quantity }))),
    expected: cases.map(items => items.reduce((sum, { cents, quantity }) => sum + cents * quantity, 0)),
  }
}

function runDocker(args, { timeoutMs = 30000, spawnProcess = spawn } = {}) {
  return new Promise(resolve => {
    let output = ''
    let done = false
    const child = spawnProcess('docker', args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const collect = data => { output = (output + data.toString()).slice(0, 12000) }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    const finish = result => { if (!done) { done = true; clearTimeout(timer); resolve({ ...result, output }) } }
    const timer = setTimeout(() => { child.kill(); finish({ timedOut: true, exitCode: null }) }, timeoutMs)
    child.on('error', error => finish({ error: error.message, exitCode: null }))
    child.on('close', code => finish({ exitCode: code }))
  })
}

async function checkCodeRepairAvailable({ spawnProcess = spawn } = {}) {
  const result = await runDocker(['image', 'inspect', IMAGE], { timeoutMs: 10000, spawnProcess })
  return result.exitCode === 0 ? { available: true } : {
    available: false,
    error: `Docker and the local ${IMAGE} image are required: ${result.error || (result.timedOut ? 'inspection timed out' : result.output.slice(0, 500))}`,
  }
}

async function runCodeRepairTests({ workspace, spawnProcess = spawn, timeoutMs = 30000 }) {
  let tempDir, candidateCopy
  const container = `clankit-eval-p03-${crypto.randomBytes(12).toString('hex')}`
  try {
    const root = await fs.realpath(workspace)
    const srcDir = path.join(root, 'src')
    const candidate = path.join(srcDir, 'calculate.cjs')
    let source
    try {
      for (const entry of [srcDir, candidate]) {
        const stat = await fs.lstat(entry)
        if (stat.isSymbolicLink()) throw new Error('Symbolic links are not permitted for the test source')
      }
      const resolved = await fs.realpath(candidate)
      if (resolved !== candidate || path.relative(root, resolved).startsWith('..')) throw new Error('Test source is outside the workspace')
      const stat = await fs.stat(resolved)
      if (!stat.isFile() || stat.size > 65536) throw new Error('Test source is not a regular file or exceeds 64 KiB')
      source = await fs.readFile(resolved)
      if (source.length > 65536) throw new Error('Test source exceeds 64 KiB')
    } catch (error) {
      return { passed: false, output: `Cannot test the candidate: ${error.message}` }
    }
    tempDir = await fs.mkdtemp(path.join(path.dirname(root), 'p03-test-'))
    candidateCopy = path.join(tempDir, 'candidate.cjs')
    await fs.writeFile(candidateCopy, source, { mode: 0o644 })
    if (candidateCopy.includes(',')) throw new Error('Unsupported temporary path')
    const cases = makeCases()
    const args = ['run', '--rm', '--name', container, '--pull=never', '--network=none', '--read-only',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=32', '--memory=128m', '--cpus=0.5',
      '--user=65534:65534', '--mount', `type=bind,source=${candidateCopy},target=/candidate.cjs,readonly`,
      '--entrypoint=node', IMAGE, '-e', TEST_PROGRAM, JSON.stringify(cases.input)]
    const result = await runDocker(args, { timeoutMs, spawnProcess })
    if (result.timedOut) await runDocker(['rm', '-f', container], { timeoutMs: 10000, spawnProcess })
    if (result.exitCode !== 0 && !result.timedOut) {
      const ready = await checkCodeRepairAvailable({ spawnProcess })
      if (!ready.available) return { passed: false, output: '', error: ready.error }
    }
    let actual
    try { actual = JSON.parse(result.output) } catch {}
    const passed = result.exitCode === 0 && Array.isArray(actual) && actual.length === cases.expected.length &&
      cases.expected.every((expected, index) => Number.isSafeInteger(actual[index]) && actual[index] === expected)
    const output = passed ? 'All order-total tests passed.' : result.timedOut ? 'Order-total tests timed out.' : `Order-total tests failed. ${result.output.slice(0, 3000)}`
    const error = result.error || (result.exitCode === 125 ? `Docker could not start the container: ${result.output.slice(0, 500)}` : null)
    return { passed, output, ...(error ? { error } : {}) }
  } catch (error) {
    return { passed: false, output: '', error: error.message }
  } finally {
    if (candidateCopy) await fs.unlink(candidateCopy).catch(() => {})
    if (tempDir) await fs.rmdir(tempDir).catch(() => {})
  }
}

module.exports = { runCodeRepairTests, checkCodeRepairAvailable, runDocker, makeCases, IMAGE }
