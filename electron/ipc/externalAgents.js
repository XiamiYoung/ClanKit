/**
 * IPC for external tools (Claude Code, Codex): what they offer, and opening a member's session in a
 * terminal.
 * Channels: external:*
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { ipcMain, app } = require('electron')
const { logger } = require('../logger')
const ds = require('../lib/dataStore')
const external = require('../agent/external')
const { getBackend, cleanEnv, unpacked } = require('../agent/external/backends')
const { createSessionStore } = require('../agent/external/sessionStore')
const terminalSessions = require('../agent/external/terminalSessions')

// Both tools use UUIDs. Anything else never reaches a command line.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isDirectory = folder => { try { return fs.statSync(folder).isDirectory() } catch { return false } }

/** Open a new terminal window running the tool. */
function launchTerminal({ executable, args, cwd, backend, platform = process.platform }) {
  const options = { cwd, env: cleanEnv(), detached: true, stdio: 'ignore' }
  let child
  if (platform === 'win32') {
    // A job object keeps only this terminal's descendants together, even when the console closes.
    // The supervisor owns the job until the console process exits, then Windows closes the job.
    const script = unpacked(path.join(__dirname, '../agent/external/windowsTerminalSupervisor.ps1'))
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-Executable', executable, '-Arguments', args.join(' '), '-WorkingDirectory', cwd, ...(backend === 'codex' ? ['-DedicatedCodex'] : [])],
      { ...options, detached: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    return new Promise((resolve, reject) => {
      const sessionId = args.at(-1)
      const tracked = SESSION_ID.test(sessionId || '')
      const terminalRecord = tracked ? terminalSessions.opened(sessionId) : null
      let ready = false
      let output = ''
      let errorOutput = ''
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Terminal supervisor did not start in time.')) }, 30000)
      child.stdout.on('data', data => {
        if (ready) return
        output += data.toString()
        if (output.includes('READY')) { ready = true; clearTimeout(timeout); child.unref(); resolve() }
      })
      child.stderr.on('data', data => { errorOutput = (errorOutput + data.toString()).slice(-2000) })
      child.once('error', error => { clearTimeout(timeout); reject(error) })
      child.once('close', code => { clearTimeout(timeout); if (tracked) ready ? terminalSessions.closed(sessionId, terminalRecord) : terminalSessions.released(sessionId, terminalRecord); if (!ready) reject(new Error(errorOutput.trim() || `Terminal supervisor exited (${code}).`)) })
    })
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

function createHandlers({ store, config, backend, probeBackend, createRunner, launch, runTask, discover }) {
  function resumable(chatId, agentId) {
    const record = store().get(chatId, agentId)
    return record && SESSION_ID.test(record.sessionId || '') ? record : null
  }

  return {
    async subscriptionUsage(providerId) {
      try {
        const settings = config()
        const provider = (settings.providers || []).find(item => item.id === providerId && ['codex', 'claude_code'].includes(item.type))
        if (!provider) return { success: false }
        const backendId = provider.type === 'codex' ? 'codex' : 'claude-code'
        const ordered = { ...settings, providers: [provider, ...settings.providers.filter(item => item !== provider)] }
        const usage = await require('../agent/external/subscriptionUsage').readSubscriptionUsage(backendId, ordered)
        return { success: true, ...usage }
      } catch {
        return { success: false }
      }
    },
    async testTask(providerId, model) {
      const settings = config()
      const providers = settings.providers || []
      const provider = providers.find(item => item.id === providerId && ['claude_code', 'codex'].includes(item.type))
      if (!provider || typeof model !== 'string' || !model.trim() || model.length > 200) return { success: false, error: 'Invalid utility model selection.' }
      const started = Date.now()
      try {
        const text = await runTask({ model, prompt: 'Reply exactly OK.', config: { ...settings, providers: [provider, ...providers.filter(item => item !== provider)] }, timeoutMs: 60000 })
        if (!text.trim()) throw new Error('The tool returned an empty response.')
        return { success: true, ms: Date.now() - started }
      } catch (error) { return { success: false, error: error.message } }
    },
    /** The tool's own MCP servers and skills for a new session outside any project folder. */
    async nativeSources(providerId, { nativeMcp = true, nativeSkills = true } = {}) {
      const settings = config()
      const providers = settings.providers || []
      const provider = providers.find(item => item.id === providerId && ['claude_code', 'codex'].includes(item.type))
      if (!provider) return { success: false, error: 'This provider has no external tool.' }
      let cwd
      try {
        cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-native-'))
        const sources = await discover({
          backend: provider.type === 'codex' ? 'codex' : 'claude-code', cwd, nativeMcp: nativeMcp !== false, nativeSkills: nativeSkills !== false, createRunner,
          config: { ...settings, providers: [provider, ...providers.filter(item => item !== provider)] },
        })
        return { success: true, ...sources }
      } catch (error) {
        return { success: false, error: error.message }
      } finally {
        // The tool may hold the folder briefly after it stops.
        if (cwd) try { fs.rmSync(cwd, { recursive: true, force: true }) } catch {}
      }
    },
    /** Where the program is, without starting it. An empty path searches the usual places. */
    async locate(id, { executablePath = '' } = {}) {
      try {
        const tool = backend(id)
        const settings = config()
        const edited = { type: tool.providerType, settings: { executablePath } }
        const found = tool.locateExecutable({ ...settings, providers: [edited, ...(settings.providers || [])] })
        return { success: true, found: !!found, path: found || null, folder: found ? path.dirname(found) : null }
      } catch (error) {
        return { success: false, found: false, error: error.message }
      }
    },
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
    async test(id, { executablePath = '' } = {}) {
      let runner
      let timer
      const settings = config()
      try {
        const tool = backend(id)
        const edited = { type: tool.providerType, settings: { executablePath } }
        const runnerConfig = { ...settings, providers: [edited, ...(settings.providers || [])] }
        let response = ''
        let permissionRequested = false
        runner = createRunner({ backend: id, cwd: os.tmpdir(), config: runnerConfig, onChunk: chunk => {
          if (chunk.type === 'text') response += chunk.text || ''
          if (chunk.type === 'permission_request') { permissionRequested = true; runner.stop() }
        } })
        const turn = (async () => {
          await runner.open()
          const result = await runner.prompt('Reply with OK. Do not use tools.', [])
          if (permissionRequested) throw new Error('The test requested permission. Check the tool settings and try again.')
          if (result.stopReason !== 'end_turn' || !response.trim()) throw new Error('The tool did not return a reply.')
          return { success: true, text: response.trim().slice(0, 300) }
        })()
        return await Promise.race([turn, new Promise((_, reject) => {
          timer = setTimeout(() => { runner.stop(); reject(new Error('The test timed out.')) }, 60000)
        })])
      } catch (error) {
        const message = String(error.message || 'Test failed.')
        return { success: false, error: message }
      } finally {
        clearTimeout(timer)
        await runner?.dispose().catch(() => {})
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
        await launch({ executable, args: tool.resumeArgs(record.sessionId), cwd: record.cwd, backend: record.backend })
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
    createRunner: external.createExternalRunner,
    runTask: args => require('../agent/modelTasks/textTask').runExternalTextTask(args),
    launch: launchTerminal,
    discover: require('../agent/external/nativeSources').discoverNativeSources,
  })
  ipcMain.handle('external:locate', (_, id, options) => handlers.locate(id, options))
  ipcMain.handle('external:probe', (_, id, options) => handlers.probe(id, options))
  ipcMain.handle('external:test', (_, id, options) => handlers.test(id, options))
  ipcMain.handle('external:subscription-usage', (_, providerId) => handlers.subscriptionUsage(providerId))
  ipcMain.handle('external:test-task', (_, providerId, model) => handlers.testTask(providerId, model))
  ipcMain.handle('external:native-sources', (_, providerId, options) => handlers.nativeSources(providerId, options))
  ipcMain.handle('external:session', (_, chatId, agentId) => handlers.session(chatId, agentId))
  ipcMain.handle('external:open-terminal', (_, chatId, agentId) => handlers.openTerminal(chatId, agentId))
  app?.on?.('before-quit', () => {
    external.disposeAll().catch(error => logger.warn('external agents did not stop cleanly:', error.message))
  })
}

module.exports = { register, createHandlers, launchTerminal }
