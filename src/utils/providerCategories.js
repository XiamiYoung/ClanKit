export const PROVIDER_CATEGORIES = ['subscription', 'api']

export function providerCategory(type) {
  if (['claude_code', 'codex', 'openai_chatgpt'].includes(type)) return 'subscription'
  return 'api'
}

export function providerDescriptionKey(type) {
  if (type === 'claude_code') return 'providerCategories.claudeCodeNote'
  if (type === 'codex') return 'providerCategories.codexNote'
  return null
}
