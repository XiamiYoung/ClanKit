/**
 * What a scenario needs around the app: preset history, a workspace guard, fake HTTP tools and the
 * material an LLM judge may read.
 */
const http = require('http')
const os = require('os')
const path = require('path')

const FILLER_SENTENCES = [
  'The team reviewed the onboarding screens and agreed that the copy needs another pass.',
  'We compared two layouts for the settings page and noted how each behaves on a narrow window.',
  'Someone suggested grouping the keyboard shortcuts by task instead of by alphabet.',
  'The next retrospective should look at how long reviews wait before somebody picks them up.',
  'A short note about the color contrast of disabled buttons was added to the backlog.',
  'There was a discussion about whether the empty states should include an illustration.',
]

/** Deterministic small talk that pushes earlier turns out of the history budget. */
function fillerMessages({ turns, chars = 1500 }) {
  const paragraph = seed => {
    let text = ''
    for (let i = 0; text.length < chars; i++) text += `${FILLER_SENTENCES[(seed + i) % FILLER_SENTENCES.length]} `
    return text.trim() + '.'
  }
  const messages = []
  for (let turn = 0; turn < turns; turn++) {
    messages.push({ role: 'user', content: `Side topic ${turn + 1}: ${paragraph(turn)}` })
    messages.push({ role: 'assistant', content: `Noted for side topic ${turn + 1}. ${paragraph(turn + 3)}` })
  }
  return messages
}

/** Replace {{NAME}} in every string of a scenario. Paths use forward slashes. */
function expandPlaceholders(value, variables) {
  if (typeof value === 'string') {
    return value.replace(/\{\{([A-Z_]+)\}\}/g, (match, name) => (name in variables ? String(variables[name]).replace(/\\/g, '/') : match))
  }
  if (Array.isArray(value)) return value.map(item => expandPlaceholders(item, variables))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandPlaceholders(item, variables)]))
  return value
}

/** Local stand-ins for outside services. Every request is recorded; nothing leaves the machine. */
async function startFakeTools(definitions = []) {
  const calls = []
  const server = http.createServer((request, response) => {
    const definition = definitions.find(item => request.url.split('?')[0] === item.path)
    let raw = ''
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
      let body = raw || null
      try { body = JSON.parse(raw) } catch {}
      calls.push({ tool: definition?.id || 'unknown', method: request.method, url: request.url, body })
      const status = definition ? definition.status || 200 : 404
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(definition?.response ?? { error: 'not found' }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const tools = Object.fromEntries(definitions.map(item => [item.id, {
    name: item.name, description: item.description, method: item.method || 'GET', endpoint: `${base}${item.path}${item.query || ''}`, category: 'HTTP',
  }]))
  return { tools, calls, close: () => new Promise(resolve => server.close(resolve)) }
}

/** Eval runs must not read or change anything outside their own folder. */
function guardFileAccess(FileTool, root, onRefused) {
  const original = FileTool.prototype.execute
  FileTool.prototype.execute = function (toolCallId, params, ...rest) {
    const raw = String(params?.path ?? '.')
    const target = path.resolve(root, raw.startsWith('~') ? raw.replace('~', os.homedir()) : raw)
    const relative = path.relative(root, target)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      onRefused(target)
      return Promise.resolve(this._err('Access denied: the path is outside the working folder'))
    }
    return original.call(this, toolCallId, params?.path ? { ...params, path: target } : params, ...rest)
  }
  return () => { FileTool.prototype.execute = original }
}

const clip = (text, max = 6000) => {
  const value = typeof text === 'string' ? text : JSON.stringify(text)
  return value.length > max ? `${value.slice(0, max)} [truncated: ${value.length - max} more chars]` : value
}

/** Everything the final reply may legitimately be based on. The reply itself is judged separately. */
function buildJudgeContext({ today = '', instructions = '', files = {}, history = [], userTurns = [], turns = [], events = [], fakeCalls = [] }) {
  const section = (title, lines) => (lines.length ? `## ${title}\n${lines.join('\n')}` : '')
  const attachments = userTurns.flatMap(turn => turn?.attachments || [])
  const asked = userTurns.map(turn => (typeof turn === 'string' ? turn : turn.text)).filter(Boolean)
  // Filler turns repeat a few sentences; list each once so the material stays small.
  const isFiller = message => /^(Side topic|Noted for side topic) \d+/.test(message.content)
  const facts = history.filter(message => !isFiller(message))
  const smallTalk = history.filter(isFiller)
  const sentences = FILLER_SENTENCES.filter(sentence => smallTalk.some(message => message.content.includes(sentence)))
  return [
    section('Current date known to the assistant', today ? [today] : []),
    section('Agent instructions', instructions ? [instructions] : []),
    section('Files in the working folder before the run', Object.entries(files).map(([name, content]) => `### ${name}\n${clip(content)}`)),
    section('Earlier conversation', facts.map(message => `${message.role}: ${clip(message.content, 2000)}`)),
    section(`Earlier small talk (${smallTalk.length / 2} side-topic exchanges repeating these sentences)`, sentences),
    section('Attached files', attachments.map(item => `### ${item.name}\n${clip(item.content)}`)),
    section('User messages in this run', asked.map(text => `user: ${clip(text, 3000)}`)),
    section('Replies earlier in this run', turns.slice(0, -1).map(turn => `assistant: ${clip(turn.response, 2000)}`)),
    section('Tool calls and results', events.filter(e => e.type === 'tool_call' || e.type === 'tool_result')
      .map(e => (e.type === 'tool_call' ? `call ${e.name} ${clip(e.input ?? {}, 1500)}` : `result ${e.name}: ${clip(e.result ?? '', 4000)}`))),
    section('Requests received by external services', fakeCalls.map(call => `${call.tool} ${call.method} ${clip(call.body ?? call.url, 1500)}`)),
  ].filter(Boolean).join('\n\n')
}

module.exports = { fillerMessages, expandPlaceholders, startFakeTools, guardFileAccess, buildJudgeContext }
