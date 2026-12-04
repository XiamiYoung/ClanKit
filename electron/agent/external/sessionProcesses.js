const { execFile } = require('child_process')

// A matching command line identifies a related client, not necessarily the actual writer.
function findSessionProcesses(sessionId, platform = process.platform) {
  if (platform !== 'win32' || !/^[0-9a-f-]{36}$/i.test(sessionId || '')) return Promise.resolve([])
  const script = "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('codex.exe','claude.exe') -and $_.CommandLine -and $_.CommandLine.Contains($env:CLANKIT_INSPECT_SESSION) } | Select-Object Name,ProcessId | ConvertTo-Json -Compress"
  return new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 5000, env: { ...process.env, CLANKIT_INSPECT_SESSION: sessionId },
  }, (error, stdout) => {
    if (error || !stdout.trim()) return resolve([])
    try {
      const parsed = JSON.parse(stdout)
      resolve([parsed].flat().filter(p => /^(codex|claude)\.exe$/i.test(p.Name) && Number.isSafeInteger(p.ProcessId) && p.ProcessId > 0).map(p => ({ name: p.Name, pid: p.ProcessId })))
    } catch { resolve([]) }
  }))
}

module.exports = { findSessionProcesses }
