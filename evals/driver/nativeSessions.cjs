'use strict'
/**
 * Evaluations leave no native sessions behind. Most items run ephemeral ones, but an item that
 * compacts or continues after a stopped reply needs a session the tool can resume. Those items run
 * like a normal chat, and the sessions they created are deleted when the item ends.
 */
const { execFile } = require('child_process')

const REQUEST_TIMEOUT_MS = 60000

function needsNativeResume(scenario) {
  const turns = scenario?.userTurns || []
  return turns.some((turn, index) => (turn?.compact && index > 0) || (turn?.stopAfterText && index < turns.length - 1))
}

/** Remembers every persisted session the runners created through these dependencies open. */
function trackNativeSessions(deps) {
  const sessions = new Map()
  const original = deps.createRunner
  deps.createRunner = options => {
    const runner = original(options)
    if (options.sessionPersistence !== 'persistent') return runner
    const open = runner.open
    runner.open = async (...args) => {
      const opened = await open(...args)
      if (opened?.sessionId) sessions.set(opened.sessionId, { backend: options.backend, sessionId: opened.sessionId, cwd: options.cwd })
      return opened
    }
    return runner
  }
  return { sessions: () => [...sessions.values()], restore: () => { deps.createRunner = original } }
}

async function deleteNativeSession({ backend, sessionId, cwd }, config) {
  const spec = require('../../electron/agent/external/runner').deps.launchSpec({ backend, config })
  if (backend === 'codex') {
    // The Codex adapter only archives a session; the program itself removes it.
    await new Promise((resolve, reject) => execFile(spec.env.CODEX_PATH, ['delete', '--force', sessionId],
      { cwd, env: spec.env, timeout: REQUEST_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => (error ? reject(new Error(String(stderr || error.message).trim())) : resolve())))
    return
  }
  const client = require('../../electron/agent/external/acpClient').createAcpClient({ ...spec, cwd })
  try {
    await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, REQUEST_TIMEOUT_MS)
    await client.request('session/delete', { sessionId }, REQUEST_TIMEOUT_MS)
  } finally {
    await client.kill()
  }
}

/** Deletes what it can and reports the rest; a failed cleanup never changes an item's result. */
async function deleteNativeSessions(sessions, config, remove = deleteNativeSession) {
  const failed = []
  for (const session of sessions) {
    try {
      await remove(session, config)
    } catch (error) {
      failed.push({ backend: session.backend, sessionId: session.sessionId, error: error.message })
    }
  }
  return { deleted: sessions.length - failed.length, failed }
}

module.exports = { needsNativeResume, trackNativeSessions, deleteNativeSessions }
