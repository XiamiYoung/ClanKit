/** External tools (Claude Code, Codex) as chat members. */
const runnerModule = require('./runner')

const BACKENDS = new Set(['claude-code', 'codex'])
const live = new Set()

const isExternalAgent = agent => BACKENDS.has(agent?.runtime)

function createExternalRunner(options) {
  const runner = runnerModule.createExternalRunner(options)
  const dispose = runner.dispose
  runner.dispose = async () => {
    live.delete(runner)
    await dispose()
  }
  live.add(runner)
  return runner
}

/** The modes and models the tool offers. Opens a session and sends nothing to a model. */
async function probeBackend({ backend, cwd, config }) {
  const runner = createExternalRunner({ backend, cwd, config })
  try {
    await runner.open()
    return runner.configOptions
  } finally {
    await runner.dispose()
  }
}

async function disposeAll() {
  await Promise.all([...live].map(runner => runner.dispose()))
}

module.exports = { isExternalAgent, createExternalRunner, probeBackend, disposeAll }
