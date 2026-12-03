const { AsyncLocalStorage } = require('async_hooks')
const { context, trace } = require('@opentelemetry/api')
const { startObservation, propagateAttributes } = require('@langfuse/tracing')

const MAX_REASON_CHARS = 2000
const runs = new AsyncLocalStorage()
const instrumented = Symbol('langfuseInstrumented')
const secretField = /^(api[-_]?key|secret[-_]?key|authorization|password|pass|token|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key)$/i

// Only telemetry copies are redacted/truncated. Agent inputs remain untouched.
function sanitize(value, secrets = [], seen = new WeakSet(), key = '') {
  if (secretField.test(key)) return '[REDACTED]'
  if (typeof value === 'string') {
    if (/^(data|b64_json)$/i.test(key) || value.startsWith('data:')) return '[BINARY OMITTED]'
    // Tool results and message content frequently contain serialized JSON.
    if (/^\s*[\[{]/.test(value)) {
      try { return JSON.stringify(sanitize(JSON.parse(value), secrets, seen)) } catch { /* Plain text. */ }
    }
    let text = value
    for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]')
    return text.length > 65536 ? `${text.slice(0, 65536)}[truncated: ${text.length - 65536} more chars omitted]` : text
  }
  if (!value || typeof value !== 'object') return value
  if (Buffer.isBuffer(value)) return '[BINARY OMITTED]'
  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)
  const result = Array.isArray(value)
    ? value.slice(0, 256).map(v => sanitize(v, secrets, seen))
    : Object.fromEntries(Object.entries(value).slice(0, 256).map(([k, v]) => [k, sanitize(v, secrets, seen, k)]))
  seen.delete(value)
  return result
}

// Telemetry must never change the result or cause agent work to run twice.
function safely(fn) { try { return fn() } catch { return undefined } }

// Optional local copy of every model request (used by the eval driver). Receives sanitized data only.
let generationSink = null
let requestUsage = false
function setGenerationSink(fn, options = {}) {
  generationSink = fn || null
  requestUsage = !!(fn && options.requestUsage)
}

function collectResponse(state, response, provider) {
  if (provider === 'openai') {
    // Cached input is reported separately so usage totals sent to Langfuse stay unchanged.
    const cached = response.usage?.prompt_tokens_details?.cached_tokens ?? response.usage?.prompt_cache_hit_tokens
    if (Number.isFinite(cached)) state.cachedInput = cached
    if (response.usage) state.usage = {
      input: response.usage.prompt_tokens,
      output: response.usage.completion_tokens,
      // Cached input is a subset of prompt_tokens, not additional input.
    }
    for (const choice of response.choices || []) {
      const message = choice.delta || choice.message || {}
      if (message.content) state.text += typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
      if (message.tool_calls) state.toolCalls.push(...message.tool_calls)
      if (choice.finish_reason) state.stopReason = choice.finish_reason
    }
  } else if (provider === 'google') {
    state.content = response.candidates?.map(c => c.content)
    const usage = response.usageMetadata
    if (usage) state.usage = { input: usage.promptTokenCount, output: usage.candidatesTokenCount }
  } else {
    if (response.type === 'message_start') state.usage = { ...response.message?.usage }
    if (response.type === 'message_delta') {
      Object.assign(state.usage, response.usage)
      state.stopReason = response.delta?.stop_reason
    }
    if (response.type === 'content_block_start') state.toolCalls.push(response.content_block)
    if (response.delta?.text) state.text += response.delta.text
    if (response.delta?.partial_json) state.toolCalls.push({ index: response.index, partial_json: response.delta.partial_json })
    if (response.usage && !response.type) state.usage = { ...response.usage }
    if (response.content) state.content = response.content
  }
}

// OpenAI streams a tool call as many small fragments grouped by `index`: the first carries id and
// name, the rest carry slices of the JSON arguments. Non-streaming responses carry whole calls.
function mergeOpenAIToolCalls(fragments) {
  const calls = new Map()
  let anonymous = 0
  for (const fragment of fragments || []) {
    const key = fragment.index !== undefined ? fragment.index : (fragment.id || `call-${anonymous++}`)
    const call = calls.get(key) || { id: '', type: 'function', function: { name: '', arguments: '' } }
    if (fragment.id) call.id = fragment.id
    if (fragment.function?.name) call.function.name = fragment.function.name
    if (typeof fragment.function?.arguments === 'string') call.function.arguments += fragment.function.arguments
    calls.set(key, call)
  }
  return [...calls.values()]
}

// Anthropic streams `content_block_start` blocks (all collected in order, so the position of a block
// is its block index) and `partial_json` slices that carry the tool input of the block at `index`.
function buildAnthropicContent(state) {
  const blocks = []
  if (state.text) blocks.push({ type: 'text', text: state.text })
  const starts = state.toolCalls.filter(call => call && call.partial_json === undefined)
  const slices = state.toolCalls.filter(call => call && call.partial_json !== undefined)
  starts.forEach((block, index) => {
    if (block.type !== 'tool_use') return
    const raw = slices.filter(slice => slice.index === index).map(slice => slice.partial_json).join('')
    let input = block.input ?? {}
    if (raw) {
      try { input = JSON.parse(raw) } catch { input = { partial_json: raw } }
    }
    blocks.push({ type: 'tool_use', id: block.id, name: block.name, input })
  })
  return blocks
}

// The model output is recorded as a standard assistant message in the provider's own wire format.
// Langfuse builds the Sessions conversation view from these shapes; a custom shape (for example a
// bare `text` field) is not recognised, which leaves the final answer out of the transcript.
function buildGenerationOutput(state, provider) {
  if (provider === 'openai') {
    const toolCalls = mergeOpenAIToolCalls(state.toolCalls)
    return {
      role: 'assistant',
      content: state.text || null,
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      ...(state.stopReason ? { finish_reason: state.stopReason } : {}),
    }
  }
  if (provider === 'anthropic') {
    return {
      role: 'assistant',
      // A non-streaming response already carries the complete content blocks.
      content: state.content || buildAnthropicContent(state),
      ...(state.stopReason ? { stop_reason: state.stopReason } : {}),
    }
  }
  return { text: state.text, toolCalls: state.toolCalls, content: state.content, stopReason: state.stopReason }
}

function wrapModelMethod(target, method, provider) {
  if (!target || typeof target[method] !== 'function' || target[method][instrumented]) return
  const original = target[method]
  function wrapped(...args) {
    const run = runs.getStore()
    if (!run) return original.apply(this, args)
    const params = args[0] || {}
    // Some OpenAI-compatible providers report streaming usage only on request. When the sink asks for
    // it, the usage is recorded and then hidden, so the caller behaves exactly as without it.
    const addedUsage = requestUsage && provider === 'openai' && params.stream && !params.stream_options
    if (addedUsage) args[0] = { ...params, stream_options: { include_usage: true } }
    const startedAt = Date.now()
    const input = safely(() => sanitize(params, run.secrets))
    const generation = safely(() => run.root.startObservation('llm.request', {
      model: params.model,
      input,
      metadata: { provider, attempt: ++run.attempt },
    }, { asType: 'generation' }))
    if (!generation) return original.apply(this, args)
    const state = { text: '', toolCalls: [], usage: {} }
    let ended = false
    const finish = (error, incomplete = false) => {
      if (ended) return
      ended = true
      run.generations.delete(finish)
      safely(() => {
        const usage = provider === 'anthropic' ? {
          input: state.usage.input_tokens,
          output: state.usage.output_tokens,
          cache_read_input_tokens: state.usage.cache_read_input_tokens,
          cache_creation_input_tokens: state.usage.cache_creation_input_tokens,
        } : state.usage
        safely(() => generationSink?.({
          provider, model: params.model, agentId: run.agentId, input, usage, startedAt, durationMs: Date.now() - startedAt,
          cachedInput: state.cachedInput ?? usage.cache_read_input_tokens ?? null,
          error: error ? sanitize(error.message || String(error), run.secrets) : null,
        }))
        generation.update({
          output: sanitize(buildGenerationOutput(state, provider), run.secrets),
          usageDetails: Object.fromEntries(Object.entries(usage).filter(([, v]) => Number.isFinite(v))),
          ...(error ? { level: 'ERROR', statusMessage: sanitize(error.message || String(error), run.secrets) }
            : incomplete ? { level: 'WARNING', statusMessage: 'Stream not fully consumed' } : {}),
        })
      })
      safely(() => generation.end())
    }
    run.generations.add(finish)
    const wrapResult = result => {
      if (!result?.[Symbol.asyncIterator]) {
        safely(() => collectResponse(state, result || {}, provider))
        finish()
        return result
      }
      // Keep SDK methods (finalMessage, abort, controller) and their receivers.
      return new Proxy(result, {
        get(object, prop) {
          if (prop === Symbol.asyncIterator) return async function* () {
            let complete = false
            try {
              for await (const event of object) {
                safely(() => collectResponse(state, event, provider))
                if (!addedUsage || !event?.usage) yield event
                else if (event.choices?.length) yield { ...event, usage: undefined }
              }
              complete = true
            } catch (error) { finish(error); throw error }
            finally { finish(null, !complete) }
          }
          const value = Reflect.get(object, prop, object)
          return typeof value === 'function' ? value.bind(object) : value
        },
      })
    }
    try {
      const result = original.apply(this, args)
      // Anthropic stream() is synchronous; never turn it into a Promise.
      return result?.then ? result.then(wrapResult, error => { finish(error); throw error }) : wrapResult(result)
    } catch (error) { finish(error); throw error }
  }
  wrapped[instrumented] = true
  target[method] = wrapped
}

function toolFailed(result) {
  let parsed = result
  if (typeof result === 'string') {
    try { parsed = JSON.parse(result) } catch { return /^Error:/i.test(result) }
  }
  return parsed?.isError === true || parsed?.success === false || !!parsed?.error
}

// Which skills were offered, loaded on demand (load_skill) and preloaded by the loop itself.
function skillSummary(loop, enabledSkills, state) {
  const ids = (enabledSkills || []).map(skill => (typeof skill === 'string' ? skill : skill?.id)).filter(Boolean)
  const loaded = [...(loop.loadedSkills?.keys?.() || [])]
  return {
    skillsAvailable: ids,
    skillsLoaded: [...new Set(state.skillCalls)],
    skillCallCount: state.skillCalls.length,
    skillsPreloaded: loaded.filter(id => !state.skillCalls.includes(id)),
  }
}

const LOCAL_USER_ID = 'testUser'
const MAX_TAG_CHARS = 200

// Session / user / tags attached to every node of the run. Langfuse tags are plain strings, so each
// one is prefixed with its kind (agent:, persona:, ...) to stay filterable. `cfg.traceAttributes`
// (set by the eval worker) takes precedence so evals keep their own session.
function buildTraceAttributes(cfg, agentPrompts, chatId) {
  const tag = (kind, value) => (value ? `${kind}:${String(value)}`.slice(0, MAX_TAG_CHARS) : null)
  const tags = [
    tag('mode', cfg.mode === 'productivity' ? 'professional' : cfg.mode ? 'roleplay' : null),
    tag('agent', agentPrompts?.groupChatContext?.agentName),
    tag('persona', agentPrompts?.userAgentName),
    tag('model', cfg.customModel),
    tag('chat', cfg.chatTitle),
    tag('chatType', cfg.chatType),
    tag('scenario', cfg._scenario),
    agentPrompts?.groupChatContext?.otherParticipants?.length ? 'group' : null,
  ].filter(Boolean)
  return {
    userId: LOCAL_USER_ID,
    ...(chatId ? { sessionId: String(chatId).slice(0, 200) } : {}),
    tags: [...new Set(tags)],
    ...cfg.traceAttributes,
  }
}

function instrumentLoop(loop, metadata = {}) {
  if (loop[instrumented] || typeof loop.run !== 'function') return
  loop[instrumented] = true
  const client = loop.isGoogle ? loop.geminiClient?.getClient() : loop.anthropicClient?.getClient()
  if (loop.isGoogle) wrapModelMethod(client?.models, 'generateContent', 'google')
  else if (loop.isOpenAI) wrapModelMethod(client?.chat?.completions, 'create', 'openai')
  else {
    wrapModelMethod(client?.messages, 'stream', 'anthropic')
    wrapModelMethod(client?.beta?.messages, 'stream', 'anthropic')
  }
  const original = loop.run
  loop.run = async function (...args) {
    const cfg = loop.config || {}
    const secrets = [cfg.apiKey, cfg.openaiApiKey, cfg.provider?.apiKey, cfg.langfuse?.secretKey]
      .concat((cfg.providers || []).map(p => p.apiKey)).filter(Boolean)
    const attributes = safely(() => buildTraceAttributes(cfg, args[5], metadata.chatId || cfg.chatId)) || {}
    const root = safely(() => propagateAttributes(attributes, () => startObservation('agent.run', {
      input: sanitize(args[0], secrets),
      metadata: { agentId: metadata.agentId, chatId: metadata.chatId || cfg.chatId, model: cfg.customModel, mode: cfg.mode, scenario: cfg._scenario },
    }, { asType: 'agent' })))
    if (!root) return original.apply(this, args)
    loop.lastTraceId = root.traceId
    const state = { root, secrets, agentId: metadata.agentId || null, attempt: 0, tools: new Map(), generations: new Set(), outcome: 'completed', pendingText: '', skillCalls: [] }
    const emit = args[3]
    args[3] = chunk => {
      safely(() => {
        if (chunk.subagentId) return
        if (chunk.type === 'text' && chunk.text?.includes('[Reached maximum iteration limit]')) state.outcome = 'max_iterations'
        if (chunk.type === 'text' && typeof chunk.text === 'string') state.pendingText = (state.pendingText + chunk.text).slice(-MAX_REASON_CHARS * 2)
        if (chunk.type === 'tool_call' && chunk.toolCallId) {
          // Text the model streamed since the previous tool call is its stated reason for this call.
          const reason = state.pendingText.trim().slice(0, MAX_REASON_CHARS)
          state.pendingText = ''
          const skillId = chunk.name === 'load_skill' && typeof chunk.input?.skill_id === 'string' ? chunk.input.skill_id : null
          // A skill load is named `skill:<id>` so Langfuse dashboards can count calls per skill by name.
          const span = root.startObservation(skillId ? `skill:${skillId}` : chunk.name, {
            input: sanitize(chunk.input, secrets),
            metadata: { toolCallId: chunk.toolCallId, ...(skillId ? { tool: 'load_skill', skillId } : {}), ...(reason ? { reason: sanitize(reason, secrets) } : {}) },
          }, { asType: 'tool' })
          if (skillId) state.skillCalls.push(skillId)
          state.tools.set(chunk.toolCallId, span)
        }
        if (chunk.type === 'tool_result' && state.tools.has(chunk.toolCallId)) {
          const span = state.tools.get(chunk.toolCallId)
          state.tools.delete(chunk.toolCallId)
          safely(() => span.update({ output: sanitize(chunk.result, secrets), ...(toolFailed(chunk.result) ? { level: 'ERROR', statusMessage: 'Tool returned an error' } : {}) }))
          safely(() => span.end())
        }
      })
      return emit?.(chunk)
    }
    return context.with(trace.setSpan(context.active(), root.otelSpan), () => runs.run(state, async () => {
      try {
        const result = await original.apply(this, args)
        if (loop.stopped) state.outcome = 'cancelled'
        safely(() => root.update({ output: sanitize(result, secrets), metadata: { outcome: state.outcome, ...skillSummary(loop, args[2], state) }, ...(state.outcome !== 'completed' ? { level: 'WARNING', statusMessage: state.outcome } : {}) }))
        return result
      } catch (error) {
        state.outcome = 'error'
        safely(() => root.update({ level: 'ERROR', statusMessage: sanitize(error.message || String(error), secrets), metadata: { outcome: 'error' } }))
        throw error
      } finally {
        for (const finish of state.generations) finish(null, true)
        for (const span of state.tools.values()) {
          safely(() => span.update({ level: 'WARNING', statusMessage: `No tool result before run ended (${state.outcome})` }))
          safely(() => span.end())
        }
        safely(() => root.end())
      }
    }))
  }
}

module.exports = { instrumentLoop, sanitize, buildGenerationOutput, buildTraceAttributes, setGenerationSink }
