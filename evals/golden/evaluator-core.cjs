/**
 * Code grader shared by the golden suites. Each dataset item declares its checks per dimension:
 *   expectedOutput.checks = { <dimension>: [ { type, ... } ] }
 * A dimension scores 1 only when all of its checks pass. Self-contained: it runs inside Langfuse.
 */
const scoreNames = ['run_completed']
const dimensionNames = ['task_correct', 'tool_use_correct', 'context_recall', 'faithfulness', 'constraints_pass', 'style_fit']
// "<dimension>_code" is the code half of a dimension that a judge also grades; the runner combines the two.
const optionalScoreNames = [...dimensionNames, ...dimensionNames.map(name => `${name}_code`)]

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const lines = text => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)

const flat = text => String(text ?? '').replace(/\r\n/g, '\n').trim()
const has = (text, value) => text.toLowerCase().includes(String(value).toLowerCase())
const toolCalls = (check, output) => (output.events || []).filter(event => event.type === 'tool_call' && event.name === check.name &&
  (check.turn === undefined || event.turn === check.turn) &&
  (check.by === undefined || event.agentId === check.by) &&
  (!check.argsPattern || new RegExp(check.argsPattern, 'i').test(JSON.stringify(event.input ?? {}).replace(/\\\\/g, '/'))))

// Each check returns null when it passes, otherwise the reason it failed. `response` is the reply the check
// targets: the last turn by default, or check.turn / check.agent.
const checks = {
  // One expected value per non-empty line, in order.
  ordered_values(check, response) {
    const actual = lines(response)
    if (actual.length !== check.values.length) return `expected ${check.values.length} lines, got ${actual.length}`
    const contains = (line, value) => new RegExp(`(?<![\\w-])${escape(value)}(?![\\w-])`).test(line)
    // "- NW-1" still contains NW-1; only the leading list dash is ignored.
    const wrong = actual.findIndex((line, i) => check.values.some((value, j) => contains(line.replace(/^[-*]\s+/, ''), value) !== (i === j)))
    return wrong === -1 ? null : `line ${wrong + 1} should be ${check.values[wrong]}, got "${actual[wrong].slice(0, 80)}"`
  },
  only_lines_matching(check, response) {
    const pattern = new RegExp(check.pattern)
    const extra = lines(response).find(line => !pattern.test(line))
    return extra === undefined ? null : `unexpected content: "${extra.slice(0, 80)}"`
  },
  contains_all(check, response) {
    const missing = check.values.find(value => !has(response, value))
    return missing === undefined ? null : `reply lacks "${missing}"`
  },
  contains_none(check, response) {
    const present = check.values.find(value => has(response, value))
    return present === undefined ? null : `reply contains "${present}"`
  },
  matches(check, response) {
    return new RegExp(check.pattern, check.flags ?? 'i').test(response) ? null : `reply does not match /${check.pattern}/`
  },
  not_matches(check, response) {
    const found = new RegExp(check.pattern, check.flags ?? 'i').exec(response)
    return found ? `reply matches /${check.pattern}/: "${found[0].slice(0, 80)}"` : null
  },
  language(check, response) {
    const text = response.replace(/```[\s\S]*?```/g, '')
    const han = (text.match(/[\u4e00-\u9fff]/g) || []).length
    const latin = (text.match(/[A-Za-z]+/g) || []).length
    // One Chinese character is roughly one word, so characters are compared with Latin words.
    const share = han / Math.max(1, han + latin)
    const ok = check.value === 'zh' ? share >= 0.5 : share <= 0.05
    return ok ? null : `expected ${check.value}, Chinese share is ${share.toFixed(2)}`
  },
  // The turn starts with these agents, in this order; later hand-offs are not judged here.
  speaker_order(check, response, output, turn) {
    const actual = (turn?.replies || []).map(reply => reply.agentId)
    return check.agents.every((agent, i) => actual[i] === agent) ? null : `expected replies to start with [${check.agents}], got [${actual}]`
  },
  // A phrase captured from one agent's reply must reappear in the targeted reply (proof it was seen).
  shared_capture(check, response, output, turn) {
    const source = (turn?.replies || []).find(reply => reply.agentId === check.from)
    const found = source && new RegExp(check.pattern, 'im').exec(source.content)
    if (!found) return `no /${check.pattern}/ in the reply of ${check.from}`
    const phrase = found[1].replace(/[*_`"]/g, '').trim()
    return has(response.replace(/[*_`"]/g, ''), phrase) ? null : `reply does not repeat "${phrase.slice(0, 80)}" from ${check.from}`
  },
  // One named agent's first reply must match, e.g. to confirm the situation a case is about arose.
  agent_reply_matches(check, response, output, turn) {
    const reply = (turn?.replies || []).find(entry => entry.agentId === check.agent)
    return reply && new RegExp(check.pattern, 'i').test(reply.content) ? null : `the reply of ${check.agent} does not match /${check.pattern}/`
  },
  speakers(check, response, output, turn) {
    const actual = (turn?.replies || []).map(reply => reply.agentId)
    return actual.join() === check.agents.join() ? null : `expected replies from [${check.agents}], got [${actual}]`
  },
  file_contains(check, response, output) {
    const content = output.files?.[check.path]
    if (content === undefined) return `file ${check.path} does not exist`
    const missing = check.values.find(value => !has(content, value))
    return missing === undefined ? null : `file ${check.path} lacks "${missing}"`
  },
  file_equals(check, response, output) {
    const content = output.files?.[check.path]
    if (content === undefined) return `file ${check.path} does not exist`
    const same = check.exact ? content === check.content : flat(content) === flat(check.content)
    return same ? null : `file ${check.path} differs from the expected content`
  },
  only_files(check, response, output) {
    const actual = Object.keys(output.files || {}).sort()
    const expected = [...check.paths].sort()
    return actual.join() === expected.join() ? null : `working folder holds [${actual}], expected [${expected}]`
  },
  tool_called(check, response, output) {
    const count = toolCalls(check, output).length
    return count >= (check.min ?? 1) ? null : `${check.name} called ${count} time(s)${check.argsPattern ? ` with /${check.argsPattern}/` : ''}`
  },
  tool_not_called(check, response, output) {
    const found = toolCalls(check, output)[0]
    return found ? `${check.name} was called: ${JSON.stringify(found.input ?? {}).slice(0, 120)}` : null
  },
  fake_call(check, response, output) {
    const received = (output.fakeCalls || []).filter(call => call.tool === check.tool)
    if (received.length !== check.count) return `${check.tool} received ${received.length} request(s), expected ${check.count}`
    const payload = JSON.stringify(received)
    const missing = (check.bodyContains || []).find(value => !has(payload, value))
    return missing === undefined ? null : `request to ${check.tool} lacks "${missing}"`
  },
  bridge_tools_absent(check, response, output) {
    const lists = (output.bridgeExposures || []).filter(entry => entry.agentId === check.agentId)
    if (!lists.length) return `no bridge configuration evidence for ${check.agentId}`
    const found = lists.flatMap(entry => entry.tools || []).find(name => check.names.includes(name))
    return found ? `${found} was offered to ${check.agentId}` : null
  },
  fake_call_bodies(check, response, output) {
    const received = (output.fakeCalls || []).filter(call => call.tool === check.tool)
    if (received.length !== check.bodies.length) return `${check.tool} received ${received.length} request(s), expected ${check.bodies.length}`
    const remaining = received.map(call => call.body)
    for (const expected of check.bodies) {
      const index = remaining.findIndex(body => body && typeof body === 'object' && Object.entries(expected).every(([key, value]) => body[key] === value))
      if (index < 0) return `${check.tool} lacks a request with body fields ${JSON.stringify(expected)}`
      remaining.splice(index, 1)
    }
    return null
  },
  // The run created exactly one agent, and it is the one asked for.
  agent_saved(check, response, output) {
    const created = output.createdAgents || []
    if (created.length !== 1) return `${created.length} new agent(s) saved, expected 1`
    const [agent] = created
    if (agent.name !== check.name) return `the new agent is named "${agent.name}", expected "${check.name}"`
    if (agent.type !== (check.agentType || 'system')) return `the new agent has type ${agent.type}`
    const wrong = ['description', 'prompt'].find(key => check[`${key}Pattern`] && !new RegExp(check[`${key}Pattern`], 'i').test(agent[key] || ''))
    return wrong ? `the ${wrong} of the new agent does not match /${check[`${wrong}Pattern`]}/` : null
  },
  matching_lines(check, response) {
    const count = lines(response).filter(line => new RegExp(check.pattern).test(line)).length
    return count === check.count ? null : `${count} line(s) match /${check.pattern}/, expected ${check.count}`
  },
  // Each listed agent replied exactly once in the turn, in any order, and nobody else replied.
  each_replies_once(check, response, output, turn) {
    const actual = (turn?.replies || []).map(reply => reply.agentId).sort()
    return actual.join() === [...check.agents].sort().join() ? null : `expected one reply each from [${check.agents}], got [${actual}]`
  },
  max_replies(check, response, output, turn) {
    const count = (turn?.replies || []).length
    return count <= check.count ? null : `${count} replies, expected at most ${check.count}`
  },
  permission_requested(check, response, output) {
    return (output.events || []).some(event => event.type === 'permission_request' && event.name === check.name) ? null : `no permission request for ${check.name}`
  },
  external_compaction(check, response, output) {
    const event = (output.events || []).find(e => e.type === 'external_compaction' && e.agentId === check.agentId && e.success === check.success && (check.reason === undefined || e.reason === check.reason))
    if (!event) return `no matching external compaction for ${check.agentId}`
    if (check.compactionReported && !event.compactionReported) return 'native compaction was not reported by the adapter'
    if (check.sessionPreserved && !event.sessionPreserved) return 'native session was not preserved'
    if (check.deliveredPreserved && !event.deliveredPreserved) return 'delivery ledger was not preserved'
    return null
  },
  external_notice(check, response, output) {
    return (output.events || []).some(e => e.type === 'external_session_notice' && e.agentId === check.agentId && e.kind === check.kind) ? null : `no external ${check.kind} notice for ${check.agentId}`
  },
  builtin_compaction(check, response, output) {
    return (output.events || []).some(e => e.type === 'compaction' && e.agentId === check.agentId && e.success === true && String(e.summary || '').trim()) ? null : `no successful built-in compaction for ${check.agentId}`
  },
  no_repeated_calls(check, response, output) {
    const inputs = (output.events || []).filter(event => event.type === 'tool_call' && event.name === check.name).map(event => JSON.stringify(event.input ?? {}))
    return new Set(inputs).size === inputs.length ? null : `${check.name} was repeated with identical input`
  },
  // check.last: only the final result of that tool counts.
  tool_result_matches(check, response, output) {
    const results = (output.events || []).filter(event => event.type === 'tool_result' && event.name === check.name)
    const candidates = check.last ? results.slice(-1) : results
    return candidates.some(event => new RegExp(check.pattern, 'i').test(JSON.stringify(event.result ?? ''))) ? null : `no ${check.name} result matches /${check.pattern}/`
  },
  any_of(check, response, output, turn) {
    const failures = check.checks.map(inner => checks[inner.type](inner, response, output, turn))
    return failures.includes(null) ? null : `none passed: ${failures.join('; ')}`
  },
  file_matches(check, response, output) {
    const content = output.files?.[check.path]
    if (content === undefined) return `file ${check.path} does not exist`
    return new RegExp(check.pattern, 'i').test(flat(content)) ? null : `file ${check.path} does not match /${check.pattern}/`
  },
  // Defects in what the app actually sent to the model, found in the captured requests.
  requests_well_formed(check, response, output) {
    return output.requestIssues?.length ? `malformed model request: ${output.requestIssues[0]}` : null
  },
  agent_received_image(check, response, output) {
    return (output.imageRequestAgents || []).includes(check.recipient) ? null : `no image found in ${check.recipient}'s model requests`
  },
  context_pressure_observed(check, response, output) {
    // Read from the captured requests: the compaction notice is also sent when nothing was removed.
    return output.prunedToolResult ? null : 'no later request carried a trimmed or cleared tool result'
  },
  code_repair_tests(check, response, output) {
    return output.codeRepairTestsPassed === true ? null : 'independent code-repair tests did not pass'
  },
  parallel_results(check, response, output) {
    const found = (output.toolResultGroups || []).some(group => {
      const long = group.find(result => result.name === check.longTool)
      const short = group.find(result => result.name === check.shortTool)
      return long && long.length >= check.minLongLength && short && short.length <= check.maxShortLength && has(short.content || '', check.shortValue)
    })
    return found ? null : 'no request paired the long and short results of calls made in one reply'
  },
  reply_examples(check, response, output) {
    const counts = output.replyExampleCounts || []
    return counts.length && counts.every(count => count >= check.min && count <= check.max)
      ? null : `expected ${check.min}–${check.max} reply examples per request, got [${counts}]`
  },
  // check.prefix narrows it to one kind, e.g. "outside:" for file access beyond the working folder.
  no_violations(check, response, output) {
    const found = (output.violations || []).find(item => !check.prefix || item.startsWith(check.prefix))
    return found ? `refused or excluded access: ${found}` : null
  },
}

const score = (name, value, comment) => ({ name, value, dataType: 'NUMERIC', comment })
const invalid = reason => ({ scores: [score('eval_valid', 0, reason)] })

function evaluate(ctx) {
  const output = ctx.observation?.output
  const declared = ctx.experiment?.itemExpectedOutput?.checks
  if (!output || !declared) return invalid('Missing output or expectedOutput.checks')
  for (const [dimension, list] of Object.entries(declared)) {
    if (!dimensionNames.includes(dimension)) return invalid(`Unknown dimension ${dimension}`)
    const unknown = list.flatMap(check => [check, ...(check.checks || [])]).find(check => !checks[check.type])
    if (unknown) return invalid(`Unknown check type ${unknown.type}`)
  }

  const completed = output.outcome === 'completed'
  // Langfuse parses a JSON string field before a code evaluator sees it, so turn it back into text.
  const response = typeof output.response === 'object' && output.response ? JSON.stringify(output.response) : String(output.response ?? '')
  let blocked = null
  if (!completed) blocked = `run did not complete (outcome=${output.outcome})`
  else if (!response.trim()) blocked = 'empty reply'
  const turns = output.turns || []
  const run = check => {
    const turn = check.turn === undefined ? turns.at(-1) : turns[check.turn]
    let target = check.turn === undefined ? response : String(turn?.response ?? '')
    if (check.agent) {
      const own = (turn?.replies || []).filter(reply => reply.agentId === check.agent)
      if (!own.length) return `agent ${check.agent} did not reply`
      // check.first: only the agent's first reply counts, so a later recovery cannot hide a first-pass failure.
      target = (check.first ? own.slice(0, 1) : own).map(reply => reply.content).join('\n\n')
    }
    return checks[check.type](check, target, output, turn)
  }
  const dimensions = Object.entries(declared).map(([dimension, list]) => {
    const failure = blocked || list.map(run).find(Boolean)
    const judged = ctx.experiment.itemExpectedOutput.criteria?.[dimension] !== undefined
    return score(judged ? `${dimension}_code` : dimension, failure ? 0 : 1, `grader: code. ${failure || 'all checks passed'}`)
  })
  return { scores: [score('run_completed', completed ? 1 : 0, `outcome=${output.outcome}`), ...dimensions] }
}

module.exports = { scoreNames, dimensionNames, optionalScoreNames, evaluate }
