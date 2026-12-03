const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const fileOperations = new Set(['read', 'write', 'edit', 'append', 'list', 'delete', 'exists', 'search', 'mkdir', 'glob', 'grep'])

function within(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
}

function isAllowedFileCall(root, input) {
  if (!input || !fileOperations.has(input.operation) || typeof input.path !== 'string' || !path.isAbsolute(input.path)) return false
  const resolved = path.resolve(input.path)
  if (!within(path.resolve(root), resolved)) return false
  let existing = resolved
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing)
  // Test the real ancestor too, including when the final output does not exist.
  if (fs.existsSync(root) && !within(fs.realpathSync(root), fs.realpathSync(existing))) return false
  return true
}

function prepareWorkspace(testCase, directory) {
  const files = Object.entries(testCase.input.files || {})
  for (const [relative] of files) {
    if (path.isAbsolute(relative) || !isAllowedFileCall(directory, { operation: 'write', path: path.resolve(directory, relative) })) {
      throw new Error('Fixture path must be relative and cannot point outside the workspace')
    }
  }
  for (const [relative, content] of files) {
    const file = path.join(directory, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf8')
  }
}

// Returned when the worker cannot produce a real result. Same shape as a normal result, with no evidence.
function failedReport(outcome, error) {
  return { outcome, error, response: '', events: [], files: {} }
}

/** Last non-empty line of a log file, so a crashed worker explains itself. Never throws. */
function lastLine(file) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim())
    return (lines[lines.length - 1] || '(no stderr output)').slice(0, 300)
  } catch { return '(stderr log unreadable)' }
}

function spawnCase(executable, args, { directory, resultPath, timeoutMs, env = process.env }) {
  return new Promise(resolve => {
    const output = fs.openSync(path.join(directory, 'worker.stdout.log'), 'w')
    const errors = fs.openSync(path.join(directory, 'worker.stderr.log'), 'w')
    const child = spawn(executable, args, { env, windowsHide: true, stdio: ['ignore', output, errors] })
    fs.closeSync(output)
    fs.closeSync(errors)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    child.once('error', () => { clearTimeout(timer); resolve(failedReport('harness_error', 'Could not start the isolated worker')) })
    child.once('close', code => {
      clearTimeout(timer)
      if (timedOut) return resolve(failedReport('timeout', 'Worker exceeded its hard deadline'))
      if (code !== 0) return resolve(failedReport('harness_error', `Worker exited with code ${code}: ${lastLine(path.join(directory, 'worker.stderr.log'))}`))
      try { resolve(JSON.parse(fs.readFileSync(resultPath, 'utf8'))) }
      catch { resolve(failedReport('harness_error', 'Worker did not produce a valid result report')) }
    })
  })
}

/**
 * The tools a suite hook (prepareRun) hands to the agent, in tools.json shape (for example code tools).
 * They reach AgentLoop.run as its user-tools argument. No tools by default.
 */
function httpToolsFor(prep) {
  const tools = prep?.tools
  if (tools === undefined || tools === null) return []
  if (!Array.isArray(tools)) throw new Error('Suite hook error: tools must be an array')
  return tools
}

/**
 * How an item becomes a conversation. `input.history` is preset earlier turns ([{ role, content }]), `input.prompt`
 * is the first user message the agent answers for real, and `input.turns` are further user messages answered one by
 * one, each with the agent's real previous replies in the history.
 */
function turnPlan(item) {
  const input = item.input || {}
  const history = input.history ?? []
  if (!Array.isArray(history) || history.some(turn => !['user', 'assistant'].includes(turn?.role) || typeof turn.content !== 'string')) {
    throw new Error(`Item "${item.id}": input.history must be an array of { role: "user" | "assistant", content: string }`)
  }
  const turns = input.turns ?? []
  if (!Array.isArray(turns) || turns.some(turn => typeof turn !== 'string' || !turn.trim())) {
    throw new Error(`Item "${item.id}": input.turns must be an array of non-empty strings`)
  }
  return { history, userTurns: [input.prompt, ...turns] }
}

/** The question a judge sees for the final turn: the whole conversation before it, then the final user message. */
function questionText(history, exchanges, finalUser) {
  const lines = [
    ...history.map(turn => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.content}`),
    ...exchanges.flatMap(exchange => [`User: ${exchange.user}`, `Assistant: ${exchange.response}`]),
  ]
  return lines.length === 0 ? finalUser : [...lines, `User: ${finalUser}`].join('\n')
}

module.exports = { isAllowedFileCall, prepareWorkspace, spawnCase, failedReport, lastLine, httpToolsFor, turnPlan, questionText }
