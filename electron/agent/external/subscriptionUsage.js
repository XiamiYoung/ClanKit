const { execFile } = require('child_process')
const { createAcpClient } = require('./acpClient')
const { getBackend, cleanEnv } = require('./backends')

/** Convert Codex rate limit windows into remaining percentages. */
function normalizeCodexUsage(result) {
  const limits = result?.rateLimits
  const windows = [limits?.primary, limits?.secondary].filter(Boolean)
  const remaining = duration => {
    const window = windows.find(item => item.windowDurationMins === duration)
    return Number.isFinite(window?.usedPercent) ? Math.max(0, Math.min(100, 100 - window.usedPercent)) : null
  }
  const reset = duration => {
    const value = windows.find(item => item.windowDurationMins === duration)?.resetsAt
    return Number.isFinite(value) ? new Date(value * 1000).toISOString() : null
  }
  return { fiveHour: remaining(300), weekly: remaining(10080), fiveHourReset: reset(300), weeklyReset: reset(10080) }
}

function normalizeClaudeUsage(result) {
  const text = typeof result?.result === 'string' ? result.result : ''
  const read = pattern => {
    const match = text.match(pattern)
    return match ? Math.max(0, Math.min(100, 100 - Number(match[1]))) : null
  }
  return {
    fiveHour: read(/Current session:\s*(\d+(?:\.\d+)?)%\s*used/i),
    weekly: read(/Current week\s*\(all models\):\s*(\d+(?:\.\d+)?)%\s*used/i),
    fiveHourReset: text.match(/Current session:[^\r\n]*?\bresets\s+([^\r\n]+)/i)?.[1]?.trim() || null,
    weeklyReset: text.match(/Current week\s*\(all models\):[^\r\n]*?\bresets\s+([^\r\n]+)/i)?.[1]?.trim() || null,
  }
}

async function readSubscriptionUsage(backend, config) {
  const executable = getBackend(backend).locateExecutable(config)
  if (!executable) throw new Error('Executable unavailable')
  if (backend === 'claude-code') {
    const stdout = await new Promise((resolve, reject) => {
      const child = execFile(executable, ['-p', '/usage', '--settings', '{"disableAllHooks":true}', '--no-session-persistence', '--output-format', 'json'], {
        env: cleanEnv(), windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024,
      }, (error, output) => error ? reject(error) : resolve(output))
      child.stdin.end()
    })
    return normalizeClaudeUsage(JSON.parse(stdout))
  }
  const client = createAcpClient({ command: executable, args: ['app-server'], env: cleanEnv() })
  try {
    await client.request('initialize', { clientInfo: { name: 'clankit-usage', version: '1.0' } }, 30000)
    client.notify('initialized', {})
    return normalizeCodexUsage(await client.request('account/rateLimits/read', {}, 30000))
  } finally {
    await client.kill()
  }
}

module.exports = { normalizeCodexUsage, normalizeClaudeUsage, readSubscriptionUsage }
