/**
 * The permissions the user set for Codex itself. The ACP adapter starts every session in its own
 * default mode, so ClanKit selects the mode that matches the configuration.
 */
const { createAcpClient } = require('./acpClient')
const { getBackend, cleanEnv } = require('./backends')

const TIMEOUT_MS = 30000

/** The adapter mode for a Codex configuration, or null to keep the adapter's default. */
function modeFor(config) {
  const sandbox = config?.sandbox_mode
  // Full access never asks for approval, so the user must have turned asking off as well.
  if (sandbox === 'danger-full-access') return config.approval_policy === 'never' ? 'agent-full-access' : null
  return sandbox === 'read-only' || sandbox === 'workspace-write' ? sandbox : null
}

/** Ask Codex for the configuration in effect in this folder, including profiles and project files. */
async function readCodexMode({ config, cwd }) {
  const command = getBackend('codex').locateExecutable(config) || 'codex'
  const client = createAcpClient({ command, args: ['app-server'], env: cleanEnv(), cwd, hideStderr: true })
  try {
    await client.request('initialize', { clientInfo: { name: 'clankit', title: 'ClanKit', version: '1.0.0' } }, TIMEOUT_MS)
    client.notify('initialized', {})
    const response = await client.request('config/read', { cwd, includeLayers: false }, TIMEOUT_MS)
    return modeFor(response?.config)
  } finally {
    await client.kill()
  }
}

module.exports = { modeFor, readCodexMode }
