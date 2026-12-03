/**
 * Runs the LLM judges from golden/llm-judges.cjs in this process. Langfuse cannot sign in to ChatGPT Plan,
 * so the runner asks the judge model itself and writes the verdict to Langfuse as the same score.
 */
const JUDGE_MODEL = 'gpt-6.1-terra'

const readPath = (source, jsonPath) => jsonPath.replace(/^\$\./, '').split('.').reduce((value, key) => value?.[key], source)

/** The judge's prompt with its variables filled in the way Langfuse fills them. */
function buildMessages(judge, { output, expectedOutput }) {
  const values = Object.fromEntries(judge.variableMapping.map(({ variable, source, jsonPath }) => {
    const value = readPath(source === 'output' ? output : expectedOutput, jsonPath)
    if (value === undefined) throw new Error(`Judge "${judge.key}": no value for {{${variable}}}`)
    return [variable, typeof value === 'string' ? value : JSON.stringify(value)]
  }))
  const messages = judge.prompt.map(part => ({
    role: part.role,
    // One pass with a function, so braces and "$" inside a value stay as they are.
    content: part.content.replace(/\{\{(\w+)\}\}/g, (match, name) => (name in values ? values[name] : match)),
  }))
  const { scoreValueInstructions, scoreReasoningInstructions } = judge.outputDefinition
  messages[0].content += `\n\nAnswer with one JSON object and nothing else: {"score": 0 or 1, "reasoning": "..."}.\nscore: ${scoreValueInstructions}\nreasoning: ${scoreReasoningInstructions}`
  return messages
}

function parseVerdict(text) {
  let verdict
  try {
    verdict = JSON.parse(String(text).match(/\{[\s\S]*\}/)[0])
  } catch {
    throw new Error(`Judge did not return JSON: ${String(text).slice(0, 200)}`)
  }
  if (verdict.score !== 0 && verdict.score !== 1) throw new Error(`Judge score must be 0 or 1, got ${JSON.stringify(verdict.score)}`)
  return { score: verdict.score, reasoning: String(verdict.reasoning || '') }
}

/** One judge's verdict on one item. An unusable answer or a failed request is asked again. */
async function judgeItem({ judge, output, expectedOutput, complete, attempts = 3 }) {
  const messages = buildMessages(judge, { output, expectedOutput })
  for (let attempt = 1; ; attempt++) {
    try {
      return parseVerdict(await complete(messages))
    } catch (error) {
      if (attempt >= attempts) throw error
    }
  }
}

/** One completion from the ChatGPT Plan provider, using the app's own sign-in. */
function chatgptCompletion({ providerId, model = JUDGE_MODEL }) {
  const { createChatgptClient } = require('../../electron/agent/core/chatgptResponsesAdapter')
  const { getChatgptAuth } = require('../../electron/lib/chatgptAuth')
  const client = createChatgptClient({ providerId, auth: getChatgptAuth() })
  return async messages => {
    const response = await client.chat.completions.create({ model, messages }, { signal: AbortSignal.timeout(180000) })
    return response.choices[0].message.content
  }
}

module.exports = { JUDGE_MODEL, buildMessages, parseVerdict, judgeItem, chatgptCompletion }
