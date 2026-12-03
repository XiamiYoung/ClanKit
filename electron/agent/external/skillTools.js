'use strict'

const fs = require('fs/promises')
const fsSync = require('fs')
const path = require('path')
const crypto = require('crypto')
const { loadSkillTools } = require('../../lib/skillToolLoader')

const result = text => ({ content: [{ type: 'text', text }] })
const denied = () => ({ ...result('Skill or resource is unavailable'), isError: true })
const inside = (parent, child) => {
  const relative = path.relative(parent, child)
  return relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)
}

function buildSkillTools({ skills, dataDir, config, agentId, agentName }) {
  const assigned = new Map((skills || []).filter(skill => skill?.id && path.basename(skill.id) === skill.id && skill.id !== '.' && skill.id !== '..').map(skill => [skill.id, skill]))
  const collected = new Map()
  const collisions = new Set()
  const skillsPath = config?.skillsPath || path.join(dataDir, 'skills')
  const skillRoots = [...new Set([skillsPath, path.join(dataDir, 'skills')])]
  const context = {
    dataPath: dataDir, skillsPath, docPath: config?.DoCPath || '', agentId, agentName, agentType: 'system', language: config?.language || 'en',
    getConfig: () => config,
    agentStore: require('../AgentStore').getInstance(dataDir),
    taskStore: require('../TaskStore').getInstance(dataDir),
    localVectorStore: require('../../lib/localVectorStore'),
    mcpManager: require('../mcp/McpManager').mcpManager,
  }
  context.regenerateIdentityCard = async targetId => {
    try {
      const target = context.agentStore.getById(targetId)
      if (!target || target.type !== 'user') return
      const { buildUserIdentityCard } = require('../userIdentityCardBuilder')
      const card = await buildUserIdentityCard(target, config || {}, config?.language === 'zh' ? 'zh' : 'en')
      if (card) context.agentStore.setIdentityCard(targetId, card)
    } catch (error) {
      require('../../logger').logger.warn('[regenerateIdentityCard] failed:', error.message)
    }
  }
  const rootsBySkill = new Map()
  for (const skill of assigned.values()) {
    for (const candidate of skillRoots) {
      try {
        const root = fsSync.realpathSync(candidate)
        const folder = fsSync.realpathSync(path.join(root, skill.id))
        if (!inside(root, folder)) continue
        const manifestPath = path.join(folder, 'manifest.json')
        if (fsSync.existsSync(manifestPath)) {
          const manifest = JSON.parse(fsSync.readFileSync(manifestPath, 'utf8'))
          for (const tool of manifest.tools || []) {
            const target = fsSync.realpathSync(path.join(folder, tool.file || ''))
            if (!inside(folder, target)) throw new Error(`Invalid skill tool path: ${skill.id}`)
          }
        }
        rootsBySkill.set(skill.id, root)
        loadSkillTools([skill], { ...context, skillsPath: root }, { registerTool: (name, instance) => {
          if (collected.has(name) || name === 'load_skill' || name === 'read_skill_resource') collisions.add(name)
          else collected.set(name, instance)
        } })
        break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
  }
  if (collisions.size) throw new Error(`Duplicate skill tool names: ${[...collisions].join(', ')}`)
  const tools = [...collected.entries()].map(([name, instance]) => {
    const definition = instance.definition()
    const knowledgeGate = name === 'manage_knowledge' ? {
      needsApproval: args => ['create_kb', 'update_kb', 'delete_kb'].includes(args.action),
      targetOf: args => args.kb?.name || args.kb?.id || args.id,
    } : {}
    return { name, description: definition.description, inputSchema: definition.input_schema, preApproved: !/^(mcp_|code_)/.test(name), ...knowledgeGate, execute: instance.execute.bind(instance) }
  })
  tools.push({
    name: 'load_skill', description: 'Load instructions for an assigned ClanKit skill.',
    inputSchema: { type: 'object', properties: { skillId: { type: 'string' } }, required: ['skillId'] }, preApproved: true,
    execute: async (_id, args) => assigned.has(args.skillId) ? result(assigned.get(args.skillId).systemPrompt || '') : denied(),
  })
  tools.push({
    name: 'read_skill_resource', description: 'Read a file from an assigned ClanKit skill.',
    inputSchema: { type: 'object', properties: { skillId: { type: 'string' }, path: { type: 'string' } }, required: ['skillId', 'path'] }, preApproved: true,
    execute: async (_id, args) => {
      if (!assigned.has(args.skillId) || typeof args.path !== 'string' || path.isAbsolute(args.path)) return denied()
      try {
        const skillsRoot = rootsBySkill.get(args.skillId)
        if (!skillsRoot) return denied()
        // Resolve like the roots above: the async realpath also expands Windows short names, so the two would not match.
        const root = fsSync.realpathSync(path.join(skillsRoot, args.skillId))
        if (!inside(skillsRoot, root)) return denied()
        const file = fsSync.realpathSync(path.join(root, args.path))
        if (!inside(root, file)) return denied()
        const stat = await fs.stat(file)
        if (!stat.isFile() || stat.size > 100000) return denied()
        return result(await fs.readFile(file, 'utf8'))
      } catch { return denied() }
    },
  })
  return tools
}

function skillRevision({ skills, dataDir, config }) {
  const hash = crypto.createHash('sha256')
  const roots = [...new Set([config?.skillsPath || path.join(dataDir, 'skills'), path.join(dataDir, 'skills')])]
  for (const skill of skills || []) {
    hash.update(JSON.stringify([skill.id, skill.name, skill.systemPrompt || '']))
    if (!skill?.id || path.basename(skill.id) !== skill.id || skill.id === '.' || skill.id === '..') continue
    for (const candidate of roots) {
      try {
        const root = fsSync.realpathSync(candidate)
        const folder = fsSync.realpathSync(path.join(root, skill.id))
        if (!inside(root, folder)) continue
        const manifest = fsSync.readFileSync(path.join(folder, 'manifest.json'))
        hash.update(manifest)
        const parsed = JSON.parse(manifest.toString('utf8'))
        for (const tool of parsed.tools || []) {
          const file = fsSync.realpathSync(path.join(folder, tool.file || ''))
          if (inside(folder, file)) hash.update(fsSync.readFileSync(file))
        }
        break
      } catch {}
    }
  }
  return hash.digest('hex')
}

module.exports = { buildSkillTools, skillRevision }
