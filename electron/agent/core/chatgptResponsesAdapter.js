function toResponsesRequest(params) {
  const instructions = [], input = []
  for (const m of params.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { if (m.content) instructions.push(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)); continue }
    if (m.role === 'tool') { input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }); continue }
    if (m.role === 'assistant') {
      if (Array.isArray(m.provider_items)) { input.push(...m.provider_items); continue }
      if (m.content) input.push({ role: 'assistant', content: m.content })
      for (const tc of m.tool_calls || []) input.push({ type: 'function_call', call_id: tc.id, namespace: 'clankit', name: tc.function.name, arguments: tc.function.arguments })
      continue
    }
    if (m.role === 'user') {
      const content = Array.isArray(m.content) ? m.content.map(p => p.type === 'text' ? { type: 'input_text', text: p.text } : p.type === 'image_url' ? { type: 'input_image', image_url: typeof p.image_url === 'string' ? p.image_url : p.image_url.url } : null).filter(Boolean) : m.content
      input.push({ role: 'user', content })
    }
  }
  const result = { model: params.model, instructions: instructions.join('\n\n') || 'You are a helpful assistant.', input, store: false, stream: true, include: ['reasoning.encrypted_content'] }
  if (params.tools?.length) result.tools = [{ type: 'namespace', name: 'clankit', description: 'ClanKit tools.', tools: params.tools.map(t => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters, strict: false })) }]
  if (['required', 'none'].includes(params.tool_choice)) result.tool_choice = params.tool_choice
  if (params.response_format?.type === 'json_object') result.text = { format: { type: 'json_object' } }
  return result
}
function createChatgptClient({ providerId, auth, createSdk = opts => new (require('openai'))(opts) }) {
  async function create(params, options = {}) {
    const { accessToken, resource } = await auth.getAccess(providerId)
    const stream = await createSdk({ apiKey: accessToken, baseURL: resource }).responses.create(toResponsesRequest(params), options)
    async function* convert() {
      const items = []; let calls = 0, terminal = false
      try {
        for await (const event of stream) {
          if (event.type === 'response.output_text.delta') yield { choices: [{ delta: { content: event.delta } }] }
          if (event.type === 'response.output_item.done') {
            const item = event.item; items.push(item)
            if (item.type === 'function_call') yield { choices: [{ delta: { tool_calls: [{ index: calls++, id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } }] } }] }
          }
          if (event.type === 'response.completed' || (event.type === 'response.incomplete' && event.response?.incomplete_details?.reason === 'max_output_tokens')) {
            terminal = true
            const usage = event.response?.usage || {}
            yield { choices: [{ delta: { provider_items: items }, finish_reason: event.type === 'response.incomplete' ? 'length' : calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens } }
          } else if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
            const detail = event.response?.error || event.error || event.response?.incomplete_details || {}
            const code = detail.code || detail.reason || 'unknown_error'
            const error = new Error(`${code}: ${detail.message || 'ChatGPT request failed'}${code === 'subscription_sharing_usage_limit_exceeded' ? ' (ChatGPT plan usage limit reached)' : ''}`)
            error.code = code; error.status = code === 'subscription_sharing_usage_limit_exceeded' ? 429 : code === 'context_length_exceeded' ? 400 : undefined; error.param = detail.param
            throw error
          }
        }
      } catch (e) { if (options.signal?.aborted) return; throw e }
      if (!terminal && !options.signal?.aborted) throw new Error('ChatGPT stream ended without response.completed')
    }
    if (params.stream) return convert()
    let content = '', toolCalls = [], finishReason, usage, providerItems
    for await (const chunk of convert()) { const c = chunk.choices[0]; content += c.delta.content || ''; if (c.delta.tool_calls) toolCalls.push(...c.delta.tool_calls.map(({ index, ...tc }) => tc)); if (c.delta.provider_items) providerItems = c.delta.provider_items; if (c.finish_reason) finishReason = c.finish_reason; if (chunk.usage) usage = chunk.usage }
    const message = { role: 'assistant', content, provider_items: providerItems }; if (toolCalls.length) message.tool_calls = toolCalls
    return { choices: [{ message, finish_reason: finishReason }], usage }
  }
  return { chat: { completions: { create } } }
}
module.exports = { toResponsesRequest, createChatgptClient }
