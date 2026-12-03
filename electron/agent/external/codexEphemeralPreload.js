'use strict'

// Loaded only in an isolated Codex ACP adapter process. Every app-server thread must be
// ephemeral, including helper threads. The parent verifies the readiness notification before
// creating an ACP session; a server that does not confirm the flag is stopped before any turn.
const childProcess = require('node:child_process')
const { syncBuiltinESMExports } = require('node:module')
const { Transform } = require('node:stream')
const { StringDecoder } = require('node:string_decoder')
const path = require('node:path')

const READY = 'clankit/ephemeral-ready'
const expected = process.env.CODEX_PATH
if (!expected) throw new Error('Ephemeral Codex requires an explicit executable path')
const norm = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
const spawn = childProcess.spawn

function lines(change) {
  let pending = ''
  const decoder = new StringDecoder('utf8')
  return new Transform({
    transform(chunk, encoding, callback) {
      try {
        pending += decoder.write(chunk)
        let end
        while ((end = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, end).replace(/\r$/, '')
          pending = pending.slice(end + 1)
          if (line) this.push(change(line) + '\n')
        }
        callback()
      } catch (error) { callback(error) }
    },
    flush(callback) {
      try { pending += decoder.end(); if (pending) this.push(change(pending)); callback() } catch (error) { callback(error) }
    },
  })
}

childProcess.spawn = function (command, args, options) {
  const isServer = typeof command === 'string' && norm(command) === norm(expected) && Array.isArray(args) && args[0] === 'app-server'
  const child = spawn.apply(this, arguments)
  if (!isServer) return child
  const starts = new Set()
  const input = lines(line => {
    const msg = JSON.parse(line)
    if (msg.method === 'thread/start') {
      if (msg.id === undefined) throw new Error('Ephemeral thread/start must have an ID')
      starts.add(msg.id)
      msg.params = { ...msg.params, ephemeral: true }
    }
    if (msg.method === 'thread/resume' || msg.method === 'thread/fork') throw new Error('Ephemeral tasks cannot resume or fork a persisted thread')
    return JSON.stringify(msg)
  })
  const output = lines(line => {
    const msg = JSON.parse(line)
    if (starts.has(msg.id)) {
      starts.delete(msg.id)
      if (!msg.error && (msg.result?.thread?.ephemeral !== true || msg.result?.thread?.path != null)) {
        throw new Error('Codex did not confirm an ephemeral thread')
      }
    }
    return line
  })
  const fail = error => { process.stderr.write(`Ephemeral Codex transport failed: ${error.message}\n`); child.kill(); process.exit(1) }
  input.on('error', fail)
  output.on('error', fail)
  const stdin = child.stdin
  const stdout = child.stdout
  input.pipe(stdin)
  stdout.pipe(output)
  child.stdin = input
  child.stdout = output
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: READY }) + '\n')
  return child
}
syncBuiltinESMExports()
