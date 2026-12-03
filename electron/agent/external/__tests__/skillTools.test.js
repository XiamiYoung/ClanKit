// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { buildSkillTools } = require('../skillTools')
const dirs = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

it('limits skill loading and resource reads to assigned skills', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-skill-')); dirs.push(dir)
  fs.mkdirSync(path.join(dir, 'skills', 'assigned'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'skills', 'assigned', 'guide.txt'), 'guide content')
  fs.writeFileSync(path.join(dir, 'private.txt'), 'private')
  const tools = buildSkillTools({ dataDir: dir, skills: [{ id: 'assigned', name: 'Assigned', systemPrompt: 'skill instructions' }], config: {}, agentId: 'a' })
  const load = tools.find(tool => tool.name === 'load_skill')
  const read = tools.find(tool => tool.name === 'read_skill_resource')
  expect((await load.execute('1', { skillId: 'assigned' })).content[0].text).toBe('skill instructions')
  expect((await load.execute('1', { skillId: 'other' })).isError).toBe(true)
  expect((await read.execute('1', { skillId: 'assigned', path: 'guide.txt' })).content[0].text).toBe('guide content')
  expect((await read.execute('1', { skillId: 'assigned', path: '../../private.txt' })).isError).toBe(true)
})

it.runIf(process.platform === 'win32')('reads resources when the data directory is given as a Windows short path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-short-path-')); dirs.push(dir)
  const long = path.join(dir, 'a long folder name')
  fs.mkdirSync(path.join(long, 'skills', 'assigned'), { recursive: true })
  fs.writeFileSync(path.join(long, 'skills', 'assigned', 'guide.txt'), 'guide content')
  const short = execFileSync('cmd', ['/d', '/s', '/c', `for %I in ("${long}") do @echo %~sI`], { windowsVerbatimArguments: true }).toString().trim()
  const read = buildSkillTools({ dataDir: short, skills: [{ id: 'assigned' }], config: {}, agentId: 'a' }).find(tool => tool.name === 'read_skill_resource')
  expect((await read.execute('1', { skillId: 'assigned', path: 'guide.txt' })).content[0].text).toBe('guide content')
})

it('refuses a skill manifest that points a tool outside its directory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-skill-')); dirs.push(dir)
  const skill = path.join(dir, 'skills', 'assigned')
  fs.mkdirSync(skill, { recursive: true })
  fs.writeFileSync(path.join(dir, 'outside.js'), 'module.exports = {}')
  fs.writeFileSync(path.join(skill, 'manifest.json'), JSON.stringify({ tools: [{ id: 'x', file: '../../outside.js', class: 'X' }] }))
  expect(() => buildSkillTools({ dataDir: dir, skills: [{ id: 'assigned' }], config: {}, agentId: 'a' })).toThrow(/Invalid skill tool path/)
})

it('requires approval for skill-based knowledge writes but allows reads', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-knowledge-gate-')); dirs.push(dir)
  const skill = path.join(dir, 'skills', 'admin')
  fs.mkdirSync(skill, { recursive: true })
  fs.writeFileSync(path.join(skill, 'manifest.json'), JSON.stringify({ tools: [{ id: 'manage_knowledge', file: 'tool.js', class: 'Tool' }] }))
  fs.writeFileSync(path.join(skill, 'tool.js'), "exports.Tool = class { definition() { return { description: 'Knowledge', input_schema: { type: 'object' } } } execute() {} }")
  const tool = buildSkillTools({ dataDir: dir, skills: [{ id: 'admin' }], config: {}, agentId: 'a' }).find(item => item.name === 'manage_knowledge')
  for (const action of ['create_kb', 'update_kb', 'delete_kb']) expect(tool.needsApproval({ action })).toBe(true)
  for (const action of ['list_kbs', 'get_kb']) expect(tool.needsApproval({ action })).toBe(false)
  expect(tool.targetOf({ kb: { name: 'Archive' } })).toBe('Archive')
  const approvals = []
  let executions = 0
  tool.execute = async () => { executions++; return { content: [] } }
  const { createToolBridge } = require('../toolBridge')
  const bridge = createToolBridge({ serverId: 's', sessionId: () => 'session', tools: [tool], approve: async request => { approvals.push(request); return false } })
  const denied = await bridge.call({ name: 'manage_knowledge', arguments: { action: 'delete_kb', id: 'archive' } })
  expect(denied.result.isError).toBe(true)
  expect(approvals[0]).toMatchObject({ toolName: 'manage_knowledge', action: 'delete_kb', target: 'archive' })
  expect(executions).toBe(0)
  await bridge.call({ name: 'manage_knowledge', arguments: { action: 'list_kbs' } })
  expect(executions).toBe(1)
})

it('asks for approval only where a built-in agent would', () => {
  const { buildSkillTools } = require('../skillTools')
  const fsNode = require('fs')
  const dir = fsNode.mkdtempSync(require('path').join(require('os').tmpdir(), 'clankit-gate-'))
  try {
    const tools = buildSkillTools({ skills: [{ id: 's', name: 'S' }], dataDir: dir, config: {}, agentId: 'a', agentName: 'A' })
    expect(tools.every(tool => tool.preApproved)).toBe(true)
  } finally {
    fsNode.rmSync(dir, { recursive: true, force: true })
  }
})
