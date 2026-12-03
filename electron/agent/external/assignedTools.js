'use strict'

/**
 * A member's assigned ClanKit tools, knowledge bases and memory, as tools for the external tool
 * bridge. What only reads runs freely; anything else needs ClanKit's own approval, whatever
 * permissions the external tool has.
 */
const crypto = require('crypto')
const te = require('../toolExecutor')
const { serializeToolResult } = require('../messageConverter')

const KNOWLEDGE_WRITES = ['create_knowledge_base', 'upload_file', 'add_text', 'delete_document']

const deps = {
  executeHttpTool: te.executeHttpTool,
  executeSmtpTool: te.executeSmtpTool,
  runCodeTool: options => require('../tools/CodeToolRunner').runCodeTool(options),
  knowledgeTool: () => new (require('../tools/KnowledgeTool').KnowledgeTool)(),
  searchHistoryTool: (memoryDir, agentId) => new (require('../tools/SearchHistoryTool').SearchHistoryTool)(memoryDir, agentId),
  newsfeedTool: () => new (require('../tools/NewsfeedTool').NewsfeedTool)(),
  memoryTools: () => {
    const { MemoryReadTool, MemoryUpdateTool } = require('../tools/MemoryTool')
    return { read: new MemoryReadTool(), update: new MemoryUpdateTool() }
  },
}

const text = value => ({ content: [{ type: 'text', text: value }] })
const failure = value => ({ ...text(value), isError: true })
const asResult = (value, name) => ({
  ...text(String(serializeToolResult(value, name))),
  ...(value?.success === false || value?.error ? { isError: true } : {}),
})
const object = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) })
const string = description => ({ type: 'string', description })

/** MCP clients accept only short names made of letters, digits, underscores and hyphens. */
function toolName(type, id) {
  const safe = String(id).replace(/[^A-Za-z0-9_-]/g, '_')
  if (safe.length <= 40) return `${type}_${safe}`
  return `${type}_${safe.slice(0, 31)}_${crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 8)}`
}

function catalogTool(tool, config) {
  const type = tool.type || 'http'
  const label = tool.name || tool.id
  const about = `${label}${tool.description ? `: ${tool.description}` : ''}`
  if (type === 'prompt') {
    return {
      name: toolName('prompt', tool.id), description: `Retrieve the prompt template ${about}`, inputSchema: object({}),
      preApproved: true, execute: async () => text(tool.promptText || ''),
    }
  }
  if (type === 'code') {
    return {
      name: toolName('code', tool.id), description: `Run the ClanKit code tool ${about}`,
      inputSchema: object({ input: string('Input for the tool') }),
      actionOf: () => 'run', targetOf: () => label,
      execute: async (_id, args, signal) => {
        const run = await deps.runCodeTool({ code: tool.code, input: args.input, signal })
        return asResult({ success: run.ok, ...(run.ok ? { result: run.result } : { error: run.error }), ...(run.logs?.length ? { logs: run.logs } : {}) }, 'code')
      },
    }
  }
  if (type === 'smtp') {
    return {
      name: toolName('smtp', tool.id), description: `Send an email with ${about}`, preApproved: true,
      inputSchema: object({
        to: string('Recipient email(s), comma-separated'), subject: string('Subject line'), body: string('Plain-text body'),
        html: string('Optional HTML body'), cc: string('CC recipient(s)'), bcc: string('BCC recipient(s)'), from_name: string('Sender display name'),
        attachments: { type: 'array', items: { type: 'string' }, description: 'File paths to attach' },
      }, ['to', 'subject', 'body']),
      execute: async (_id, args) => asResult(await deps.executeSmtpTool(config || {}, args), 'smtp'),
    }
  }
  const method = (tool.method || 'GET').toUpperCase()
  const params = [...new Set([...(tool.endpoint || '').matchAll(/\{(\w+)\}/g)].map(match => match[1]))]
  const reads = method === 'GET' || method === 'HEAD'
  return {
    name: toolName('http', tool.id), description: `${method} request: ${about}`,
    inputSchema: object({
      ...Object.fromEntries(params.map(name => [name, string(`URL parameter: ${name}`)])),
      ...(reads ? {} : { body: { type: 'object', description: "Request body (JSON), merged with the tool's template" } }),
    }, params),
    preApproved: true,
    execute: async (_id, args) => asResult(await deps.executeHttpTool(tool, args), 'http'),
  }
}

function knowledgeBridgeTool() {
  const definition = deps.knowledgeTool()
  return {
    name: 'clankit_knowledge',
    description: definition.description,
    inputSchema: definition.schema(),
    actionOf: args => args.operation,
    targetOf: args => args.file_path || args.kb_id || args.name,
    needsApproval: args => KNOWLEDGE_WRITES.includes(args.operation),
    execute: (id, args) => deps.knowledgeTool().execute(id, args),
  }
}

function directTool(tool) {
  return { name: tool.name, description: tool.description, inputSchema: tool.schema(), preApproved: true,
    execute: (id, args, signal) => tool.execute(id, args, signal) }
}

/** The memory tools of a built-in agent, limited to this member's memory and the user's. */
function memoryBridgeTools(agentId, agentName, userAgentId) {
  const target = { type: 'string', enum: ['self', 'user'], description: "Whose memory: this member's own (default) or what is known about the user" }
  const ownerOf = args => args.target === 'user'
    ? (userAgentId ? { agent_id: userAgentId, agent_type: 'users' } : null)
    : { agent_id: agentId, agent_type: 'system' }
  const nobody = () => failure('This chat has no user persona to keep memory for.')
  return [
    {
      name: 'read_memory', description: "Read this member's ClanKit memory, or what ClanKit remembers about the user.",
      inputSchema: object({ target, section: string('Optional section name, e.g. Preferences') }),
      preApproved: true,
      execute: async (id, args) => {
        const owner = ownerOf(args)
        return owner ? deps.memoryTools().read.execute(id, { section: args.section, ...owner }) : nobody()
      },
    },
    {
      name: 'update_memory', description: "Add, update or remove an entry in this member's ClanKit memory, or in the user's.",
      inputSchema: object({
        target, section: string('Section: Preferences, Communication, Technical, Projects, Personal or Interaction Notes'),
        action: { type: 'string', enum: ['add', 'update', 'remove'] }, entry: string('The memory entry'),
        old_entry: string('For update: the text to replace'),
      }, ['section', 'action', 'entry']),
      preApproved: true,
      execute: async (id, args) => {
        const owner = ownerOf(args)
        if (!owner) return nobody()
        return deps.memoryTools().update.execute(id, {
          section: args.section, action: args.action, entry: args.entry, old_entry: args.old_entry,
          ...(owner.agent_type === 'system' ? { agent_name: agentName } : {}), ...owner,
        })
      },
    },
  ]
}

function buildAssignedTools({ httpTools = [], clanKitToolsEnabled = true, knowledgeEnabled = false, memory = false, memoryEditing = true, memoryDir, analysisTargetId, config, agentId, agentName, userAgentId = null }) {
  const news = clanKitToolsEnabled ? deps.newsfeedTool() : null
  news?.setConfig(config || {})
  return [
    ...(clanKitToolsEnabled ? httpTools.filter(tool => tool?.id).map(tool => catalogTool(tool, config)) : []),
    ...(knowledgeEnabled ? [knowledgeBridgeTool()] : []),
    ...(news ? [directTool(news)] : []),
    ...(memory && memoryEditing ? memoryBridgeTools(agentId, agentName, userAgentId) : []),
    ...(memory ? [directTool(deps.searchHistoryTool(memoryDir, analysisTargetId || agentId))] : []),
  ]
}

/** Where assigned tools keep credentials, in the shape the reply redactor reads. */
const toolSecretSources = (tools = []) => tools
  .filter(tool => (tool.type || 'http') === 'http')
  .map(tool => ({ url: tool.endpoint, headers: Object.entries(tool.headers || {}).map(([name, value]) => ({ name, value })) }))

module.exports = { buildAssignedTools, toolSecretSources, deps }
