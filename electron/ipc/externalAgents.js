/**
 * IPC for external tools (Claude Code, Codex): what they offer, and opening a member's session in a
 * terminal.
 * Channels: external:*
 */
const fs = require('fs')
const os = require('os')
const { spawn } = require('child_process')
const { ipcMain, app } = require('electron')
const { logger } = require('../logger')
const ds = require('../lib/dataStore')
const external = require('../agent/external')
const { getBackend, cleanEnv } = require('../agent/external/backends')
const { createSessionStore } = require('../agent/external/sessionStore')

// Both tools use UUIDs. Anything else never reaches a command line.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isDirectory = folder => { try { return fs.statSync(folder).isDirectory() } catch { return false } }

/** Open a new terminal window running the tool. */
function launchTerminal({ executable, args, cwd, platform = process.platform }) {
  const options = { cwd, env: cleanEnv(), detached: true, stdio: 'ignore' }
  let child
  if (platform === 'win32') {
    // `start` gives the program a console window of its own. The arguments are a fixed word and a
    // validated session id, and the program path is quoted, so cmd has nothing to interpret.
    child = spawn('cmd.exe', ['/d', '/s', '/c', `"start "ClanKit" "${executable}" ${args.join(' ')}"`],
      { ...options, detached: false, windowsHide: true, windowsVerbatimArguments: true })
  } else if (platform === 'darwin') {
    const script = [
      'on run argv',
      'set line_ to "cd " & quoted form of item 1 of argv & " &&"',
      'repeat with i from 2 to count of argv',
      'set line_ to line_ & " " & quoted form of item i of argv',
      'end repeat',
      'tell application "Terminal" to do script line_',
      'tell application "Terminal" to activate',
      'end run',
    ].flatMap(line => ['-e', line])
    child = spawn('osascript', [...script, cwd, executable, ...args], options)
  } else {
    child = spawn('x-terminal-emulator', ['-e', executable, ...args], options)
  }
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

function createHandlers({ store, config, backend, probeBackend, launch }) {
  function resumable(chatId, agentId) {
    const record = store().get(chatId, agentId)
    return record && SESSION_ID.test(record.sessionId || '') ? record : null
  }

  return {
    // `executablePath` is the value being edited in the settings page, which may not be saved yet.
    async probe(id, { executablePath } = {}) {
      let path = null
      try {
        let settings = config()
        const tool = backend(id)
        if (executablePath !== undefined) {
          const edited = { type: tool.providerType, settings: { executablePath } }
          settings = { ...settings, providers: [edited, ...(settings.providers || [])] }
        }
        path = tool.locateExecutable(settings)
        const offered = await probeBackend({ backend: id, cwd: os.tmpdir(), config: settings })
        return { success: true, found: true, path, ...offered }
      } catch (error) {
        return { success: false, found: !!path, path, modes: [], models: [], error: error.message }
      }
    },
    async session(chatId, agentId) {
      const record = resumable(chatId, agentId)
      if (!record) return { success: true, session: null }
      const { sessionId, cwd } = record
      return { success: true, session: { sessionId, cwd, command: backend(record.backend).resumeCommand(sessionId) } }
    },
    async openTerminal(chatId, agentId) {
      try {
        const record = resumable(chatId, agentId)
        if (!record) return { success: false, error: 'This member has no session to resume yet.' }
        if (!isDirectory(record.cwd)) return { success: false, error: `The working folder does not exist: ${record.cwd}` }
        const tool = backend(record.backend)
        const executable = tool.locateExecutable(config())
        if (!executable) return { success: false, error: `${tool.name} was not found on this computer.` }
        await launch({ executable, args: tool.resumeArgs(record.sessionId), cwd: record.cwd })
        return { success: true }
      } catch (error) {
        return { success: false, error: error.message }
      }
    },
  }
}

function register() {
  const handlers = createHandlers({
    store: () => createSessionStore(ds.paths().DATA_DIR),
    config: () => ds.readJSON(ds.paths().CONFIG_FILE, {}),
    backend: getBackend,
    probeBackend: external.probeBackend,
    launch: launchTerminal,
  })
  ipcMain.handle('external:probe', (_, id, options) => handlers.probe(id, options))
  ipcMain.handle('external:session', (_, chatId, agentId) => handlers.session(chatId, agentId))
  ipcMain.handle('external:open-terminal', (_, chatId, agentId) => handlers.openTerminal(chatId, agentId))
  app?.on?.('before-quit', () => {
    external.disposeAll().catch(error => logger.warn('external agents did not stop cleanly:', error.message))
  })
}

module.exports = { register, createHandlers, launchTerminal }
