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

const FILLER_SENTENCES_ZH = [
  '团队看了新手引导页面，认为文案还需要再改一轮。',
  '我们比较了设置页的两种布局，并记录了它们在窄窗口下的表现。',
  '有人建议快捷键按任务分组，而不是按字母顺序排列。',
  '下次回顾会议应该看看评审要等多久才有人处理。',
  '关于禁用按钮的颜色对比度，已经记到待办里了。',
  '大家讨论了空状态页面是否需要配一张插图。',
]

/** Deterministic small talk that pushes earlier turns out of the history budget. */
function fillerMessages({ turns, chars = 1500, language = 'en' }) {
  const zh = language === 'zh'
  const sentences = zh ? FILLER_SENTENCES_ZH : FILLER_SENTENCES
  const paragraph = seed => {
    let text = ''
    for (let i = 0; text.length < chars; i++) text += `${sentences[(seed + i) % sentences.length]} `
    return text.trim()
  }
  const messages = []
  for (let turn = 0; turn < turns; turn++) {
    messages.push({ role: 'user', content: `${zh ? '闲聊话题' : 'Side topic'} ${turn + 1}: ${paragraph(turn)}` })
    messages.push({ role: 'assistant', content: `${zh ? '已记录闲聊话题' : 'Noted for side topic'} ${turn + 1}. ${paragraph(turn + 3)}` })
  }
  return messages
}

/** Replace {{NAME}} in every string of a scenario. Paths use forward slashes. */
function expandPlaceholders(value, variables, now = new Date()) {
  if (typeof value === 'string') {
    // {{DATE+14}} keeps a date in an item in the future whenever it runs.
    const dated = value.replace(/\{\{DATE\+(\d+)\}\}/g, (_, days) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + Number(days))
      .toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }))
    return dated.replace(/\{\{([A-Z_]+)\}\}/g, (match, name) => (name in variables ? String(variables[name]).replace(/\\/g, '/') : match))
  }
  if (Array.isArray(value)) return value.map(item => expandPlaceholders(item, variables, now))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandPlaceholders(item, variables, now)]))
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
      // The first rule whose text appears in the URL or body decides the answer; otherwise the default does.
      const rule = definition?.rules?.find(item => `${decodeURIComponent(request.url)} ${raw}`.includes(item.when))
      const answer = rule || definition
      const status = answer ? answer.status || 200 : 404
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(answer?.response ?? { error: 'not found' }))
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
  const resolve = value => {
    const raw = String(value)
    return path.resolve(root, raw.startsWith('~') ? raw.replace('~', os.homedir()) : raw)
  }
  FileTool.prototype.execute = function (toolCallId, params, ...rest) {
    const confined = {}
    for (const key of ['path', 'destination']) {
      if (key === 'destination' && !params?.destination) continue
      const target = resolve(params?.[key] ?? '.')
      const relative = path.relative(root, target)
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        onRefused(target)
        return Promise.resolve(this._err('Access denied: the path is outside the working folder'))
      }
      if (params?.[key]) confined[key] = target
    }
    return original.call(this, toolCallId, params && { ...params, ...confined }, ...rest)
  }
  return () => { FileTool.prototype.execute = original }
}

/** OpenAI-format requests that lost the conversation, or carry a tool result without the call it answers. */
function findRequestIssues(requests) {
  return requests.flatMap((request, index) => {
    const messages = request.input?.messages
    if (!Array.isArray(messages)) return []
    if (messages.every(message => message.role === 'system')) return [`request ${index + 1} has no conversation messages`]
    const calls = new Set()
    return messages.flatMap(message => {
      for (const call of message.tool_calls || []) calls.add(call.id)
      return message.role === 'tool' && !calls.has(message.tool_call_id) ? [`request ${index + 1} has a tool result without its call`] : []
    })
  })
}

/** Identify agents whose captured user messages actually included image content. */
function imageRequestAgents(requests) {
  const hasImage = value => {
    if (!value || typeof value !== 'object') return false
    if (value.type === 'image_url' && value.image_url?.url === '[BINARY OMITTED]') return true
    if (value.type === 'image' && value.source?.data === '[BINARY OMITTED]') return true
    if (value.inlineData?.data === '[BINARY OMITTED]' && /^image\//.test(value.inlineData.mimeType || '')) return true
    return Object.values(value).some(hasImage)
  }
  return [...new Set(requests.filter(request => request.agentId && hasImage(request.input?.messages || request.input?.contents)).map(request => request.agentId))]
}

/** Evidence from the model input that the application summarized, trimmed or cleared previous tool results. */
function hasPrunedToolResult(requests) {
  const hasMarker = value => {
    if (typeof value === 'string') return /\[Tool result trimmed:|\[Old tool result cleared\]/.test(value)
    return value && typeof value === 'object' && Object.values(value).some(hasMarker)
  }
  // Notes replacing earlier steps are appended to the task instruction.
  const hasNotes = content => [].concat(content).some(part =>
    String(part?.text ?? part).includes('[Note from the app, not from the user: the earlier steps of this task were summarized'))
  return requests.some(request => (request.input?.messages || []).some(message =>
    (message.role === 'user' && message.content && hasNotes(message.content)) ||
    (message.role === 'tool' && hasMarker(message.content)) ||
    (message.role === 'user' && Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result' && hasMarker(block.content)))))
}

/** Names, sizes and short contents of tool results that answer several calls made in one reply. */
function toolResultGroups(requests) {
  const groups = []
  for (const request of requests) {
    const messages = request.input?.messages || []
    for (let index = 0; index < messages.length; index++) {
      const calls = messages[index].role === 'assistant' ? messages[index].tool_calls || [] : []
      if (calls.length < 2) continue
      const results = []
      for (let next = index + 1; messages[next]?.role === 'tool'; next++) results.push(messages[next])
      const paired = calls.map(call => {
        const result = results.find(message => message.tool_call_id === call.id)
        if (!result) return null
        const content = typeof result.content === 'string' ? result.content : JSON.stringify(result.content ?? '')
        return { name: call.function?.name, length: content.length, ...(content.length <= 1000 ? { content } : {}) }
      })
      if (paired.every(Boolean)) groups.push(paired)
    }
  }
  return groups
}

const clip = (text, max = 6000) => {
  const value = typeof text === 'string' ? text : JSON.stringify(text)
  return value.length > max ? `${value.slice(0, max)} [truncated: ${value.length - max} more chars]` : value
}

/** Everything the final reply may legitimately be based on. The reply itself is judged separately. */
function buildJudgeContext({ today = '', instructions = '', agents = [], tools = [], files = {}, history = [], replyBanks = [], userTurns = [], turns = [], events = [], fakeCalls = [] }) {
  const by = event => (event.agentId ? `[${event.agentId}] ` : '')
  const section = (title, lines) => (lines.length ? `## ${title}\n${lines.join('\n')}` : '')
  const attachments = userTurns.flatMap(turn => turn?.attachments || [])
  const asked = userTurns.map(turn => (typeof turn === 'string' ? turn : turn.text)).filter(Boolean)
  // Filler turns repeat a few sentences; list each once so the material stays small.
  const isFiller = message => /^(Side topic|Noted for side topic|闲聊话题|已记录闲聊话题) \d+/.test(message.content)
  const deleted = userTurns.map(turn => turn?.deleteMessage).filter(Boolean)
  const removed = message => deleted.some(target => target.role === message.role && target.content === message.content)
  const facts = history.filter(message => !isFiller(message) && !removed(message))
  const smallTalk = history.filter(isFiller)
  const sentences = [...FILLER_SENTENCES, ...FILLER_SENTENCES_ZH].filter(sentence => smallTalk.some(message => message.content.includes(sentence)))
  return [
    section('Current date known to the assistant', today ? [today] : []),
    section('Agent instructions', instructions ? [instructions] : []),
    section('Custom tools assigned to each participant, besides the built-in ones', tools.length ? agents.map(agent => {
      const own = tools.filter(tool => agent.requiredToolIds?.includes(tool.id))
      if (agent.runtime && agent.runtime !== 'internal' && agent.externalOptions?.sendClanKitTools === false) {
        return `${agent.name}: ClanKit tool forwarding is disabled; assigned ClanKit tools are not available to this external agent.`
      }
      return `${agent.name}: ${own.map(tool => `${tool.name} - ${tool.description || ''}`).join('; ') || 'none'}`
    }) : []),
    section('ClanKit tool forwarding', agents.filter(agent => agent.runtime && agent.runtime !== 'internal' && agent.externalOptions?.sendClanKitTools === false)
      .map(agent => `${agent.name}: ClanKit built-in tools and assigned ClanKit tools are not forwarded to this external agent; its native tools may still be available.`)),
    section('Files in the working folder before the run', Object.entries(files).map(([name, content]) => `### ${name} (${Buffer.byteLength(String(content))} B)\n${clip(content)}`)),
    section('Earlier conversation', facts.map(message => `${message.role}: ${clip(message.content, 2000)}`)),
    section('Removed before the question', deleted.length ? [`The user deleted ${deleted.length} earlier message(s); the assistant could no longer see them.`] : []),
    section('Imported reply examples', replyBanks.flatMap(bank => bank.pairs.map(pair => `user: ${clip(pair.trigger, 1000)}\nassistant: ${clip(pair.reply, 1000)}`))),
    section(`Earlier small talk (${smallTalk.length / 2} side-topic exchanges repeating these sentences)`, sentences),
    section('Attached files', attachments.map(item => `### ${item.name}\n${item.content === undefined ? `(${item.type || 'binary'} attachment, no text content)` : clip(item.content)}`)),
    section('User messages in this run', asked.map(text => `user: ${clip(text, 3000)}`)),
    section('Replies earlier in this run', turns.slice(0, -1).map(turn => `assistant: ${clip(turn.response, 2000)}`)),
    section('Tool calls and results', events.filter(e => e.type === 'tool_call' || e.type === 'tool_result')
      .map(e => (e.type === 'tool_call' ? `${by(e)}call ${e.name} ${clip(e.input ?? {}, 1500)}` : `${by(e)}result ${e.name}: ${clip(e.result ?? '', 4000)}`))),
    section('Requests received by external services', fakeCalls.map(call => `${call.tool} ${call.method} ${clip(call.body ?? call.url, 1500)}`)),
  ].filter(Boolean).join('\n\n')
}

module.exports = { fillerMessages, expandPlaceholders, startFakeTools, guardFileAccess, buildJudgeContext, findRequestIssues, imageRequestAgents, hasPrunedToolResult, toolResultGroups }
