// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const preload = path.resolve(__dirname, '../codexEphemeralPreload.js')

function exercise(response, command = 'thread/start') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-ephemeral-proxy-'))
  const server = `const readline = require('readline'); readline.createInterface({input:process.stdin}).on('line', line => { const m = JSON.parse(line); process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:m.id, result:{thread:{ephemeral:${response},path:null}}, received:m.params})+'\\n') })`
  fs.writeFileSync(path.join(cwd, 'app-server'), server)
  const client = `const cp=require('child_process'); const p=cp.spawn(process.execPath,['app-server'],{cwd:process.cwd()}); p.stderr.pipe(process.stderr); p.stdout.pipe(process.stdout); p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:${JSON.stringify(command)},params:{ephemeral:false}})+'\\n'); setTimeout(()=>p.kill(),1000)`
  try {
    return spawnSync(process.execPath, ['--require', preload, '-e', client], { cwd, env: { ...process.env, CODEX_PATH: process.execPath }, encoding: 'utf8', timeout: 5000 })
  } finally { fs.rmSync(cwd, { recursive: true, force: true }) }
}

describe('Codex ephemeral adapter transport', () => {
  it('forces ephemeral threads and preserves the app-server response', () => {
    const result = exercise('true')
    expect(result.status).toBe(0)
    const messages = result.stdout.trim().split('\n').map(line => JSON.parse(line))
    expect(messages[0].method).toBe('clankit/ephemeral-ready')
    expect(messages[1].received.ephemeral).toBe(true)
    expect(messages[1].result.thread.ephemeral).toBe(true)
  })

  it('fails before exposing a thread if the app-server does not confirm it is ephemeral', () => {
    const result = exercise('false')
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('"result"')
  })

  it.each(['thread/resume', 'thread/fork'])('does not permit %s in an ephemeral task', command => {
    const result = exercise('true', command)
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('"result"')
  })
})
