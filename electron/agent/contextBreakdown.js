/**
 * How much of one request each kind of content takes, for the context inspector. Sizes are characters
 * with the same rough token estimate the budget uses.
 */
const { estimateTokens } = require('./core/tokenEstimate')

const CATEGORIES = ['fixed', 'scene', 'capabilities', 'history', 'task', 'reference']

// A line that starts a section of the system prompt, and the category of the text from there on.
// Anything under no listed heading, the persona included, is a fixed instruction.
const SECTIONS = [
  [/^## (ROLE|PROFESSIONAL MODE|专业模式|GROUP CHAT)/, 'scene'],
  [/^## (ACTIVE SKILLS|MCP SERVERS|Your Assigned Tools)/, 'capabilities'],
  [/^(## (User Profile|What I remember|Knowledge Context)|CURRENT DATE:|## WORKING FOLDER)/, 'reference'],
  [/^(## |You are "|TOOLS:|CLANKIT DATA DIRECTORY:|FILE PLACEMENT:|GUIDELINES:)/, 'fixed'],
]

const textOf = message => (typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content ?? message ?? ''))

function measureContext({ systemPrompt = '', tools = [], messages = [] } = {}) {
  const chars = Object.fromEntries(CATEGORIES.map(key => [key, 0]))

  const lines = systemPrompt ? systemPrompt.split('\n') : []
  let category = 'fixed'
  lines.forEach((line, index) => {
    category = SECTIONS.find(([heading]) => heading.test(line))?.[1] || category
    chars[category] += line.length + (index < lines.length - 1 ? 1 : 0)
  })

  for (const tool of tools) chars.capabilities += JSON.stringify(tool).length

  const taskIndex = messages.map(m => m.role === 'user' && !(Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result'))).lastIndexOf(true)
  messages.forEach((message, index) => {
    chars[index === taskIndex ? 'task' : 'history'] += textOf(message).length
  })

  return CATEGORIES.map(key => ({ key, chars: chars[key], tokens: estimateTokens('x'.repeat(chars[key])) }))
}

module.exports = { measureContext }
