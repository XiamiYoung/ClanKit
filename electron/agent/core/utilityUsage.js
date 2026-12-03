/** Token usage of a one-shot utility call, in the shape chat usage is accumulated in. */
function utilityUsage(response) {
  const google = response?.usageMetadata
  const usage = response?.usage || {}
  const cached = google?.cachedContentTokenCount ?? usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens ?? 0
  // Google and OpenAI count cached tokens inside the prompt; Anthropic reports them separately.
  const prompt = google?.promptTokenCount ?? usage.prompt_tokens
  return {
    inputTokens: prompt === undefined ? usage.input_tokens || 0 : Math.max(0, prompt - cached),
    outputTokens: google?.candidatesTokenCount ?? usage.completion_tokens ?? usage.output_tokens ?? 0,
    cacheCreationTokens: usage.cache_creation_input_tokens || 0,
    cacheReadTokens: cached,
  }
}

module.exports = { utilityUsage }
