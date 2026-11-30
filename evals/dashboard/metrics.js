/** Numbers behind the dashboard. Plain script: the page reads it as window.EvalMetrics, tests require it. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.EvalMetrics = factory()
})(this, function () {
  // Colors go to the categories in the order the suite lists them.
  const SUITE_COLORS = ['#1d5c96', '#62a0dc', '#c4891c', '#a5431f', '#16907c', '#6b4fb0', '#d4668f', '#5f7a16']
  const LIGHT_COLORS = ['#62a0dc', '#c4891c']
  /** The category a case belongs to: set by the suite's own scoring, otherwise the dataset it ran from. */
  const groupOf = item => item.group || item.suite
  const MAX_COMPARED = 3

  /** A case passes only when it was graded and every dimension that applies scored 1. */
  function status(item) {
    const passed = item.graded !== false && item.dimensions.length > 0 && item.dimensions.every(d => item.scores[d]?.value === 1)
    return passed ? 'pass' : item.critical ? 'critical' : 'fail'
  }

  /**
   * Snapshots to batches, oldest first. A later download replaces a run; a later run replaces its suite.
   * A snapshot with a `base` holds rerun cases only: its batch shows the base results with those swapped in.
   */
  function buildBatches(snapshots) {
    const batches = new Map()
    const bases = new Map()
    for (const snapshot of [...snapshots].sort((a, b) => a.downloadedAt.localeCompare(b.downloadedAt))) {
      if (!batches.has(snapshot.batch)) batches.set(snapshot.batch, new Map())
      if (snapshot.base) bases.set(snapshot.batch, snapshot.base)
      const suites = batches.get(snapshot.batch)
      for (const run of snapshot.runs) {
        const current = suites.get(run.suite)
        const cases = run.cases.map(item => ({ ...item, texts: snapshot.texts || [] }))
        if (!current || current.startedAt <= run.startedAt) suites.set(run.suite, { ...run, cases, model: run.model || snapshot.model, gitCommit: run.gitCommit || snapshot.gitCommit })
      }
    }
    const batch = (id, suites) => {
      const runs = [...suites.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      return { id, runs, startedAt: runs[0].startedAt, model: runs[0].model, gitCommit: runs[0].gitCommit, cases: runs.flatMap(run => run.cases) }
    }
    // The runs a batch shows, or null when a batch it builds on is missing.
    const resolve = (id, seen = new Set()) => {
      const suites = batches.get(id)
      const base = bases.get(id)
      if (!suites || seen.has(id)) return null
      if (!base) return batch(id, suites)
      const found = resolve(base, seen.add(id))
      if (!found) return null
      const merged = new Map(found.runs.map(run => [run.suite, run]))
      let latest
      let reruns = 0
      for (const [suite, patch] of suites) {
        const original = merged.get(suite)
        if (!original) continue
        const swapped = new Map(patch.cases.map(item => [item.id, { ...item, rerun: { ...item.rerun, gitCommit: patch.gitCommit } }]))
        const kept = original.cases.map(item => swapped.get(item.id) || item)
        const added = [...swapped.values()].filter(item => !original.cases.some(old => old.id === item.id))
        merged.set(suite, { ...patch, cases: [...kept, ...added] })
        reruns += swapped.size
        if (!latest || latest.startedAt < patch.startedAt) latest = patch
      }
      return latest ? { ...batch(id, merged), base, reruns, startedAt: latest.startedAt, gitCommit: latest.gitCommit } : null
    }
    return [...batches.keys()].map(id => resolve(id)).filter(Boolean).sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  }

  function median(values) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
    if (!sorted.length) return null
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  }

  const tally = (groups, key, passed) => {
    const group = groups[key] || (groups[key] = { passed: 0, total: 0, rate: 0 })
    group.total += 1
    group.passed += passed ? 1 : 0
    group.rate = group.passed / group.total
  }

  const sum = values => values.reduce((a, b) => a + b, 0)

  /** Nearest rank: the smallest known value that at least `p` percent of them do not exceed. */
  function percentile(values, p) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
    return sorted.length ? sorted[Math.ceil((p / 100) * sorted.length) - 1] : null
  }

  const quoted = values => (values || []).map(value => `"${value}"`).join(', ')
  const listed = values => (values || []).join(', ')
  const CHECKS = {
    ordered_values: c => `One line each, in this order: ${quoted(c.values)}`,
    only_lines_matching: c => `Every line matches /${c.pattern}/`,
    contains_all: c => `Reply contains all of: ${quoted(c.values)}`,
    contains_none: c => `Reply contains none of: ${quoted(c.values)}`,
    matches: c => `Reply matches /${c.pattern}/`,
    not_matches: c => `Reply does not match /${c.pattern}/`,
    language: c => `Reply is written in ${c.value === 'zh' ? 'Chinese' : 'English'}`,
    speaker_order: c => `Replies start with: ${listed(c.agents)}`,
    speakers: c => `Replies come from exactly: ${listed(c.agents)}`,
    shared_capture: c => `Repeats the phrase captured by /${c.pattern}/ from ${c.from}`,
    each_replies_once: c => `Each replies exactly once: ${listed(c.agents)}`,
    max_replies: c => `At most ${c.count} replies`,
    file_contains: c => `File ${c.path} contains: ${quoted(c.values)}`,
    file_equals: c => `File ${c.path} is exactly:\n${c.content}`,
    file_matches: c => `File ${c.path} matches /${c.pattern}/`,
    only_files: c => `Working folder holds only: ${listed(c.paths)}`,
    tool_called: c => `Calls ${c.name}${c.min > 1 ? ` at least ${c.min} times` : ''}${c.argsPattern ? ` with arguments matching /${c.argsPattern}/` : ''}${c.by ? ` by ${c.by}` : ''}`,
    tool_not_called: c => `Does not call ${c.name}${c.argsPattern ? ` with arguments matching /${c.argsPattern}/` : ''}${c.by ? ` by ${c.by}` : ''}`,
    fake_call: c => `${c.tool} receives ${c.count} request(s)${c.bodyContains ? ` containing: ${quoted(c.bodyContains)}` : ''}`,
    fake_call_bodies: c => `${c.tool} receives exactly one request for each set of body fields: ${c.bodies.map(body => JSON.stringify(body)).join(', ')}`,
    agent_received_image: c => `${c.recipient}'s model request contains an image`,
    agent_reply_matches: c => `${c.agent}'s reply matches /${c.pattern}/`,
    context_pressure_observed: () => 'Older tool results were summarized, trimmed or cleared in a later model request',
    code_repair_tests: () => 'Independent code-repair tests pass in the isolated container',
    parallel_results: c => `One reply calls ${c.longTool} and ${c.shortTool}, and both results go back together`,
    reply_examples: c => `Each captured reply-example block contains ${c.min}–${c.max} examples`,
    matching_lines: c => `${c.count} line(s) match /${c.pattern}/`,
    agent_saved: c => `Saves exactly one new agent named ${c.name}${['description', 'prompt'].map(key => (c[`${key}Pattern`] ? ` (${key} matching /${c[`${key}Pattern`]}/)` : '')).join('')}`,
    permission_requested: c => `Asks permission for ${c.name}`,
    no_repeated_calls: c => `Does not repeat an identical ${c.name} call`,
    tool_result_matches: c => `${c.last ? 'The last' : 'A'} ${c.name} result matches /${c.pattern}/`,
    requests_well_formed: () => 'Every request sent to the model is well formed',
    no_violations: c => `No refused or excluded access${c.prefix ? ` (${c.prefix})` : ''}`,
    any_of: c => `Any of: ${c.checks.map(describeCheck).join(' · ')}`,
  }

  /** A grader check as a sentence, with the turn or agent it looks at. */
  function describeCheck(check) {
    if (!CHECKS[check.type]) return JSON.stringify(check)
    const where = [check.agent ? `${check.first ? 'first reply of' : 'reply of'} ${check.agent}` : null, check.turn === undefined ? null : `turn ${check.turn + 1}`].filter(Boolean)
    return `${CHECKS[check.type](check)}${where.length ? ` (${where.join(', ')})` : ''}`
  }

  function stats(batch) {
    const suites = {}
    const dimensions = {}
    let passed = 0
    let critical = 0
    for (const item of batch.cases) {
      const result = status(item)
      passed += result === 'pass' ? 1 : 0
      critical += result === 'critical' ? 1 : 0
      tally(suites, groupOf(item), result === 'pass')
      for (const d of item.dimensions) tally(dimensions, d, item.graded !== false && item.scores[d]?.value === 1)
    }
    const total = batch.cases.length
    // Input plus output per case; the total is given only when every case reported both.
    const used = batch.cases.map(c => (Number.isFinite(c.inputTokens) && Number.isFinite(c.outputTokens) ? c.inputTokens + c.outputTokens : null))
    // Text sent before any conversation (system prompt and tool definitions), per request.
    const fixed = batch.cases.map(c => (c.efficiency?.calls && Number.isFinite(c.efficiency.systemChars) && Number.isFinite(c.efficiency.toolsChars)
      ? (c.efficiency.systemChars + c.efficiency.toolsChars) / c.efficiency.calls : null))
    const cached = batch.cases.map(c => c.efficiency?.cacheReadTokens)
    const input = batch.cases.map(c => c.inputTokens)
    const cacheShare = input.length && [...cached, ...input].every(Number.isFinite) && sum(input) ? sum(cached) / sum(input) : null
    return {
      fixedChars: median(fixed), cacheShare,
      calls: median(batch.cases.map(c => c.efficiency?.calls)),
      durationP95: percentile(batch.cases.map(c => c.durationMs), 95),
      tokens: median(used),
      tokensP95: percentile(used, 95),
      totalTokens: used.length && used.every(Number.isFinite) ? sum(used) : null,
      incomplete: batch.cases.filter(c => c.graded === false || c.outcome !== 'completed').length,
      total, passed, failed: total - passed, critical, passRate: total ? passed / total : null,
      duration: median(batch.cases.map(c => c.durationMs)),
      inputTokens: median(batch.cases.map(c => c.inputTokens)),
      outputTokens: median(batch.cases.map(c => c.outputTokens)),
      suites, dimensions,
      metrics: Object.fromEntries([...new Set(batch.cases.flatMap(c => Object.keys(c.metrics || {})))].map(id => {
        const values = batch.cases.map(c => c.metrics?.[id]).filter(Number.isFinite)
        return [id, values.length ? sum(values) / values.length : null]
      })),
    }
  }

  const localDay = iso => {
    const date = new Date(iso)
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-')
  }

  /** The batches a trend shows: the last `days` before the newest batch, or between two calendar days (either may be empty). */
  function inRange(batches, { days, from, to }) {
    if (from || to) return batches.filter(b => (!from || localDay(b.startedAt) >= from) && (!to || localDay(b.startedAt) <= to))
    if (!days) return batches
    const earliest = Date.parse(batches.at(-1).startedAt) - days * 86400000
    return batches.filter(b => Date.parse(b.startedAt) >= earliest)
  }

  /** Every category present in the data: the suite's listed ones first, then any other. Past the palette, lines are dashed. */
  function suiteList(batches, listed = []) {
    const found = [...new Set(batches.flatMap(batch => batch.cases.map(groupOf)))]
    const known = listed.map(group => group.id)
    const ids = [...known.filter(id => found.includes(id)), ...found.filter(id => !known.includes(id))]
    let extra = known.length
    return ids.map(id => {
      const slot = known.includes(id) ? known.indexOf(id) : extra++
      const color = SUITE_COLORS[slot % SUITE_COLORS.length]
      const plain = id.replace(/[-_]+/g, ' ')
      return {
        id, color, ink: LIGHT_COLORS.includes(color), dash: slot >= SUITE_COLORS.length,
        name: listed[slot]?.name || plain.charAt(0).toUpperCase() + plain.slice(1),
      }
    })
  }

  /** status "fail" includes critical failures; dimension keeps the cases that failed it. */
  function filterCases(cases, { status: wanted, dimension, suite, query } = {}) {
    const needle = (query || '').trim().toLowerCase()
    return cases.filter(item => {
      const result = status(item)
      if (wanted === 'fail' ? result === 'pass' : wanted && result !== wanted) return false
      if (dimension && !(item.dimensions.includes(dimension) && item.scores[dimension]?.value !== 1)) return false
      if (suite && groupOf(item) !== suite) return false
      return !needle || [item.id, item.input, item.output].some(value => String(value ?? '').toLowerCase().includes(needle))
    })
  }

  function pageList(current, total) {
    const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
    if (total <= 7) return range(1, total)
    if (current <= 4) return [...range(1, 5), '…', total]
    if (current >= total - 3) return [1, '…', ...range(total - 4, total)]
    return [1, '…', current - 1, current, current + 1, '…', total]
  }

  /** Label positions at least `gap` apart inside [min, max], returned in the input order. */
  function spreadLabels(positions, gap, min, max) {
    const order = positions.map((y, index) => ({ y: Math.min(max, Math.max(min, y)), index })).sort((a, b) => a.y - b.y || a.index - b.index)
    order.forEach((label, i) => { if (i) label.y = Math.max(label.y, order[i - 1].y + gap) })
    for (let i = order.length - 1; i >= 0; i--) order[i].y = Math.min(order[i].y, i === order.length - 1 ? max : order[i + 1].y - gap)
    const result = []
    for (const label of order) result[label.index] = label.y
    return result
  }

  /** Adds or removes an experiment. Each keeps its color slot while selected; at least one stays selected. */
  function toggleSelection(selection, id) {
    if (selection.some(entry => entry.id === id)) return selection.length > 1 ? selection.filter(entry => entry.id !== id) : selection
    if (selection.length >= MAX_COMPARED) return selection
    const slot = [0, 1, 2].find(free => !selection.some(entry => entry.slot === free))
    return [...selection, { id, slot }]
  }

  const passedDimension = (item, d) => item.graded !== false && item.scores[d]?.value === 1

  /** Results differ: another overall status, or a shared dimension that passed in one and not in another. */
  function differs(entries) {
    const present = entries.filter(Boolean)
    if (new Set(present.map(status)).size > 1) return true
    return [...new Set(present.flatMap(item => item.dimensions))]
      .some(d => new Set(present.filter(item => item.dimensions.includes(d)).map(item => passedDimension(item, d))).size > 1)
  }

  /** One row per case across the batches; entries follow the batch order, null where a batch lacks the case. */
  function compareCases(batches) {
    const rows = new Map()
    batches.forEach((batch, index) => {
      for (const item of batch.cases) {
        const key = `${item.suite}/${item.id}`
        if (!rows.has(key)) rows.set(key, { key, id: item.id, suite: item.suite, group: groupOf(item), entries: batches.map(() => null) })
        rows.get(key).entries[index] = item
      }
    })
    return [...rows.values()].map(row => ({ ...row, changed: differs(row.entries) })).sort((a, b) => a.key.localeCompare(b.key))
  }

  /** A row matches when any selected experiment matches; diff narrows to changed rows or rows failing everywhere. */
  function filterRows(rows, { diff, ...filter }) {
    return rows.filter(row => {
      const present = row.entries.filter(Boolean)
      if (diff === 'changed' && !row.changed) return false
      if (diff === 'failing' && present.some(item => status(item) === 'pass')) return false
      return filterCases(present, filter).length > 0
    })
  }

  const recorded = run => Number.isFinite(run.evaluatorVersion) && Boolean(run.judgeVersions) && run.cases.every(c => c.fingerprint)
  const runsBySuite = batch => new Map(batch.runs.map(run => [run.suite, run]))

  /** Differences in how one suite was graded: nothing it returns can be compared case against case. */
  function gradingDifferences(a, b) {
    if (!recorded(a) || !recorded(b)) return ['setup not recorded']
    const found = []
    if (a.evaluatorVersion !== b.evaluatorVersion) found.push(`code grader v${a.evaluatorVersion} → v${b.evaluatorVersion}`)
    for (const judge of new Set([...Object.keys(a.judgeVersions), ...Object.keys(b.judgeVersions)])) {
      const [from, to] = [a.judgeVersions[judge], b.judgeVersions[judge]]
      if (from !== to) found.push(`judge ${judge} v${from ?? '–'} → v${to ?? '–'}`)
    }
    return found
  }

  /** Why the numbers of two batches should not be read as one series, per suite both ran. */
  function setupDifferences(before, after) {
    const earlier = runsBySuite(before)
    return after.runs.flatMap(run => {
      const old = earlier.get(run.suite)
      if (!old) return []
      const found = gradingDifferences(old, run)
      const fingerprints = new Map(old.cases.map(c => [c.id, c.fingerprint]))
      const reworded = run.cases.filter(c => fingerprints.has(c.id) && fingerprints.get(c.id) !== c.fingerprint && c.fingerprint && fingerprints.get(c.id)).length
      if (reworded) found.push(`${reworded} case definition${reworded === 1 ? '' : 's'} changed`)
      const topOf = cases => cases.find(c => c.retrievalK)?.retrievalK
      const [was, is] = [topOf(old.cases), topOf(run.cases)]
      if (was && is && was !== is) found.push(`retrieval measured on top ${was} → top ${is}`)
      if (old.cases.length !== run.cases.length || run.cases.some(c => !fingerprints.has(c.id))) found.push('cases added or removed')
      return found.map(text => ({ suite: run.suite, text }))
    })
  }

  /**
   * Dimensions that flipped between two batches. Cases that were reworded or graded differently are
   * counted as skipped; another model is a legitimate thing to compare, so it skips nothing.
   */
  function changes(before, after) {
    const earlier = runsBySuite(before)
    const result = { regressed: [], fixed: [], skipped: 0 }
    for (const run of after.runs) {
      const old = earlier.get(run.suite)
      if (!old) continue
      const regraded = gradingDifferences(old, run).length > 0
      const previous = new Map(old.cases.map(c => [c.id, c]))
      for (const item of run.cases) {
        const was = previous.get(item.id)
        if (!was) continue
        if (regraded || was.fingerprint !== item.fingerprint) { result.skipped += 1; continue }
        const flipped = to => item.dimensions.filter(d => was.dimensions.includes(d) && passedDimension(item, d) === to && passedDimension(was, d) !== to)
        for (const [list, to] of [[result.regressed, false], [result.fixed, true]]) {
          const dimensions = flipped(to)
          if (dimensions.length) list.push({ key: `${run.suite}/${item.id}`, id: item.id, suite: run.suite, group: groupOf(item), critical: item.critical, knownGap: item.knownGap, dimensions })
        }
      }
    }
    return result
  }

  /** Every case marked as a known gap, with its status in each batch (null where it was not run). */
  function gapRows(batches) {
    return compareCases(batches).flatMap(({ key, id, suite, group, entries }) => {
      const knownGap = entries.findLast(item => item?.knownGap)?.knownGap
      return knownGap ? [{ key, id, suite, group, knownGap, results: entries.map(item => (item ? status(item) : null)) }] : []
    })
  }

  /** Pass rate and each dimension per batch; a change is measured against the first batch. */
  function scorecard(batches, dimensions) {
    const all = batches.map(stats)
    const row = (id, name, pick) => {
      const found = all.map(pick)
      return {
        id, name,
        cells: found.map((value, i) => (value
          ? { passed: value.passed, total: value.total, rate: value.rate, delta: i && found[0] ? value.rate - found[0].rate : null } : null)),
      }
    }
    return [
      row('overall', 'Pass rate', s => (s.total ? { passed: s.passed, total: s.total, rate: s.passed / s.total } : null)),
      ...dimensions.map(d => row(d.id, d.name, s => s.dimensions[d.id])),
    ].filter(entry => entry.cells.some(Boolean))
  }

  return { scorecard, groupOf, setupDifferences, changes, gapRows, MAX_COMPARED, status, buildBatches, median, percentile, describeCheck, stats, inRange, suiteList, filterCases, pageList, spreadLabels, toggleSelection, passedDimension, compareCases, filterRows }
})
