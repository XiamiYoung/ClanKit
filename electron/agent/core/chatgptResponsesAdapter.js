function toResponsesRequest(params) {
  const instructions = [], input = []
  for (const m of params.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { if (m.content) instructions.push(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)); continue }
    if (m.role === 'tool') { input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }); continue }
    if (m.role === 'assistant') {
      const items = Array.isArray(m.provider_items) ? m.provider_items : []
      input.push(...items)
      if (m.content && !items.some(item => item.type === 'message')) {
        input.push({ role: 'assistant', content: m.content })
      }
      const callIds = new Set(items.filter(item => item.type === 'function_call').map(item => item.call_id))
      for (const tc of m.tool_calls || []) {
        if (callIds.has(tc.id)) continue
        input.push({ type: 'function_call', call_id: tc.id, namespace: 'clankit', name: tc.function.name, arguments: tc.function.arguments })
      }
      continue
    }
    if (m.role === 'user') {
      const content = Array.isArray(m.content) ? m.content.map(p => p.type === 'text' ? { type: 'input_text', text: p.text } : p.type === 'image_url' ? { type: 'input_image', image_url: typeof p.image_url === 'string' ? p.image_url : p.image_url.url } : null).filter(Boolean) : m.content
      input.push({ role: 'user', content })
    }
  }
  const result = { model: params.model, instructions: instructions.join('\n\n') || 'You are a helpful assistant.', input, store: false, stream: true, include: ['reasoning.encrypted_content'] }
  if (params.reasoning_effort) result.reasoning = { effort: params.reasoning_effort }
  if (params.tools?.length) result.tools = [{ type: 'namespace', name: 'clankit', description: 'ClanKit tools.', tools: params.tools.map(t => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters, strict: false })) }]
  if (params.webSearch && params.tool_choice !== 'none') {
    result.tools = [...(result.tools || []), { type: 'web_search' }]
  }
  if (['required', 'none'].includes(params.tool_choice)) result.tool_choice = params.tool_choice
  if (params.response_format?.type === 'json_object') result.text = { format: { type: 'json_object' } }
  return result
}

function outputItemKey(item) {
  if (item.type === 'function_call' && item.call_id) return 'function_call:' + item.call_id
  return item.id || item
}

function createChatgptClient({ providerId, auth, effort = null, createSdk = opts => new (require('openai'))(opts) }) {
  async function create(params, options = {}) {
    const { accessToken, resource } = await auth.getAccess(providerId)
    const stream = await createSdk({ apiKey: accessToken, baseURL: resource }).responses.create(toResponsesRequest(effort ? { reasoning_effort: effort, ...params } : params), options)
    async function* convert() {
      const items = new Map()
      const emittedCalls = new Set()
      let terminal = false
      function toolCallChunk(item) {
        if (item.type !== 'function_call' || !item.call_id || emittedCalls.has(item.call_id)) return null
        const index = emittedCalls.size
        emittedCalls.add(item.call_id)
        return { choices: [{ delta: { tool_calls: [{
          index, id: item.call_id, type: 'function',
          function: { name: item.name, arguments: item.arguments },
        }] } }] }
      }
      try {
        for await (const event of stream) {
          if (event.type === 'response.output_text.delta') yield { choices: [{ delta: { content: event.delta } }] }
          if (event.type === 'response.output_item.done') {
            const item = event.item
            items.set(outputItemKey(item), item)
            if (params.webSearch && item.type === 'web_search_call') {
              yield { choices: [{ delta: { web_search_call: item } }] }
            }
            const callChunk = toolCallChunk(item)
            if (callChunk) yield callChunk
          }
          if (event.type === 'response.completed' || (event.type === 'response.incomplete' && event.response?.incomplete_details?.reason === 'max_output_tokens')) {
            terminal = true
            const usage = event.response?.usage || {}
            // The completion snapshot can omit items that were sent in the stream.
            const output = new Map(items)
            for (const item of event.response?.output || []) {
              const key = outputItemKey(item)
              output.set(key, { ...output.get(key), ...item })
              const callChunk = toolCallChunk(item)
              if (callChunk) yield callChunk
            }
            const sources = new Map()
            for (const item of output.values()) {
              for (const part of item.type === 'message' ? item.content || [] : []) {
                for (const annotation of part.annotations || []) {
                  if (annotation.type !== 'url_citation') continue
                  try {
                    const url = new URL(annotation.url)
                    if (['https:', 'http:'].includes(url.protocol)) {
                      sources.set(url.href, url.href.replace(/</g, '%3C').replace(/>/g, '%3E'))
                    }
                  } catch { /* Ignore malformed citations. */ }
                }
              }
            }
            if (sources.size) {
              const content = '\n\n' + [...sources.values()].map(url => '- <' + url + '>').join('\n')
              yield { choices: [{ delta: { content } }] }
            }
            yield {
              choices: [{ delta: { provider_items: [...output.values()] }, finish_reason: event.type === 'response.incomplete' ? 'length' : emittedCalls.size ? 'tool_calls' : 'stop' }],
              ...(Number.isFinite(usage.input_tokens) && Number.isFinite(usage.output_tokens) ? {
                usage: {
                  prompt_tokens: usage.input_tokens,
                  completion_tokens: usage.output_tokens,
                  prompt_tokens_details: { cached_tokens: usage.input_tokens_details?.cached_tokens || 0 },
                  completion_tokens_details: { reasoning_tokens: usage.output_tokens_details?.reasoning_tokens || 0 },
                },
              } : {}),
            }
          } else if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
            const detail = event.response?.error || event.error || event.response?.incomplete_details || event
            const code = detail.code || detail.reason || 'unknown_error'
            const error = new Error(`${code}: ${detail.message || 'ChatGPT request failed'}${code === 'subscription_sharing_usage_limit_exceeded' ? ' (ChatGPT plan usage limit reached)' : ''}`)
            error.code = code; error.status = code === 'subscription_sharing_usage_limit_exceeded' ? 429 : code === 'context_length_exceeded' ? 400 : undefined; error.param = detail.param
            throw error
          }
        }
      } catch (e) { if (options.signal?.aborted) return; throw e }
      if (!terminal && !options.signal?.aborted) throw new Error('ChatGPT stream ended without response.completed')
    }
    if (params.stream) {
      const converted = convert()
      const first = await converted.next()
      return (async function* () {
        try {
          if (!first.done) yield first.value
          yield* converted
        } finally {
          await converted.return()
        }
      })()
    }
    let content = '', toolCalls = [], finishReason, usage, providerItems
    for await (const chunk of convert()) { const c = chunk.choices[0]; content += c.delta.content || ''; if (c.delta.tool_calls) toolCalls.push(...c.delta.tool_calls.map(({ index, ...tc }) => tc)); if (c.delta.provider_items) providerItems = c.delta.provider_items; if (c.finish_reason) finishReason = c.finish_reason; if (chunk.usage) usage = chunk.usage }
    const message = { role: 'assistant', content, provider_items: providerItems }; if (toolCalls.length) message.tool_calls = toolCalls
    return { choices: [{ message, finish_reason: finishReason }], usage }
  }
  return { chat: { completions: { create } } }
}
module.exports = { toResponsesRequest, createChatgptClient }
