/**
 * Minimal Agent Client Protocol client: JSON-RPC 2.0, one message per line over the stdio of an
 * adapter process.
 */
const { spawn, execFile } = require('child_process')
const readline = require('readline')

const STDERR_TAIL = 2000

function createAcpClient({ command, args, env, cwd, onUpdate, onRequest, onExit, onNotification, hideStderr = false }) {
  const pending = new Map()
  const incoming = new Map()
  let nextId = 0
  let stderr = ''
  let exited = null

  const child = spawn(command, args, {
    env, cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    // Its own process group, so the whole tree can be signalled at once.
    detached: process.platform !== 'win32',
  })

  let resolveExit
  const gone = new Promise(resolve => { resolveExit = resolve })

  function finish(detail) {
    if (exited) return
    exited = Object.assign(new Error(`The external agent process stopped unexpectedly (${detail}).${stderr && !hideStderr ? ` ${stderr.trim()}` : ''}`), { code: 'adapter_crashed' })
    for (const request of pending.values()) request.reject(exited)
    for (const controller of incoming.values()) controller.abort()
    incoming.clear()
    pending.clear()
    resolveExit()
    onExit?.(exited)
  }

  child.on('error', error => finish(error.message))
  child.on('exit', (code, signal) => finish(signal || `exit code ${code}`))
  child.stdin.on('error', () => {})
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-STDERR_TAIL) })

  const send = message => {
    if (!exited) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  async function answer(message) {
    const controller = new AbortController()
    incoming.set(message.id, controller)
    try {
      if (!onRequest) throw new Error('Not supported')
      const result = await onRequest(message.method, message.params, controller.signal)
      if (controller.signal.aborted) throw Object.assign(new Error('Request cancelled'), { code: 'cancelled' })
      send({ id: message.id, result })
    } catch (error) {
      send({ id: message.id, error: { code: controller.signal.aborted ? -32800 : -32601, message: error.message } })
    } finally {
      incoming.delete(message.id)
    }
  }

  readline.createInterface({ input: child.stdout }).on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message.method) {
      if (message.id !== undefined) answer(message)
      else if (message.method === '$/cancel_request') incoming.get(message.params?.requestId)?.abort()
      else if (message.method === 'session/update') onUpdate?.(message.params)
      else onNotification?.(message.method, message.params)
      return
    }
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error) {
      const detail = message.error.data?.details || message.error.data?.message
      request.reject(Object.assign(new Error(`${message.error.message}${detail ? `: ${detail}` : ''}`), { rpcCode: message.error.code }))
    } else {
      request.resolve(message.result)
    }
  })

  return {
    /** Without a timeout the request waits as long as the process lives (a turn can take hours). */
    request(method, params, timeoutMs) {
      if (exited) return Promise.reject(exited)
      const id = ++nextId
      return new Promise((resolve, reject) => {
        const timer = timeoutMs && setTimeout(() => {
          pending.delete(id)
          reject(Object.assign(new Error(`The external agent did not answer ${method} in time.`), { code: 'adapter_crashed' }))
        }, timeoutMs)
        pending.set(id, {
          resolve: value => { clearTimeout(timer); resolve(value) },
          reject: error => { clearTimeout(timer); reject(error) },
        })
        send({ id, method, params })
      })
    },
    notify(method, params) {
      send({ method, params })
    },
    /** End the adapter and everything it started. Safe to call more than once. */
    kill() {
      if (exited || !child.pid) return gone
      if (process.platform === 'win32') {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, error => { if (error) child.kill() })
      } else {
        try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
      }
      return gone
    },
  }
}

module.exports = { createAcpClient }
