/* Renders the static dashboard. Case text is only ever inserted as text nodes, never as HTML. */
(function () {
  const M = window.EvalMetrics
  let SUITES = [] // the suites present in the snapshots, set on start
  let DIMENSIONS = [] // the chosen suite's, from its suite.json
  let SET = null // the chosen suite
  // Identity colors of the compared experiments, by selection slot.
  const EXPERIMENT_COLORS = ['#1d5c96', '#c4891c', '#a5431f']
  const STATUS = { pass: { label: 'Pass' }, fail: { label: 'Fail' }, critical: { label: 'Critical' } }
  const state = { batches: [], selection: [], range: '0', from: '', to: '', caseKey: null, tab: 'overview', page: 1, pageSize: 10, node: 0, traceRun: null, expanded: false, sort: null, hidden: new Set() }

  const $ = id => document.getElementById(id)

  function build(node, attributes, children) {
    for (const [key, value] of Object.entries(attributes || {})) {
      if (value === null || value === undefined || value === false) continue
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      else node.setAttribute(key, value === true ? '' : value)
    }
    node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false).map(child => (child instanceof Node ? child : String(child))))
    return node
  }
  const h = (tag, attributes, ...children) => build(document.createElement(tag), attributes, children)
  const s = (tag, attributes, ...children) => build(document.createElementNS('http://www.w3.org/2000/svg', tag), attributes, children)
  const fill = (id, ...children) => $(id).replaceChildren(...children.flat().filter(Boolean))

  const percent = rate => (rate === null || rate === undefined ? '—' : `${(rate * 100).toFixed(1)}%`)
  const seconds = ms => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s` : '—')
  const number = value => (Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '—')
  const compact = value => (value >= 1000 ? `${+(value / 1000).toFixed(1)}K` : String(+value.toFixed(1)))
  const tokens = value => (Number.isFinite(value) ? compact(value) : '—')
  const day = iso => new Date(iso).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })
  const clock = iso => new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
  const dateTime = iso => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  const suiteName = id => SUITES.find(x => x.id === id)?.name || id
  const dimensionName = id => DIMENSIONS.find(x => x.id === id)?.name || id
  const caseKey = item => `${item.suite}/${item.id}`
  const groupName = item => suiteName(M.groupOf(item))
  const metricValue = (metric, value) => (!Number.isFinite(value) ? '—' : metric.format === 'percent' ? percent(value) : value.toFixed(2))

  function tooltip(event, lines) {
    const box = $('tooltip')
    if (!lines) { box.hidden = true; return }
    box.replaceChildren(...lines.map((line, i) => h('div', { class: i ? '' : 'tip-title' }, line.color ? h('span', { class: 'dot', style: `background:${line.color}` }) : null, line.text ?? line)))
    box.hidden = false
    box.style.left = `${Math.max(8, Math.min(event.clientX + 14, window.innerWidth - box.offsetWidth - 8))}px`
    box.style.top = `${Math.max(8, event.clientY - box.offsetHeight - 10)}px`
  }

  // ---- Headline numbers ----

  const known = value => value !== null && value !== undefined
  const shownAs = (metric, value) => (Number.isFinite(value) ? Number(value.toFixed(metric.format === 'percent' ? 3 : 2)) : null)

  /** Change against the previous batch as a pill; `good` says which direction is an improvement (0 = neither). */
  function delta(current, previous, { good, format, relative, setup }) {
    if (!known(previous) || !known(current)) return null
    const change = relative ? (previous ? ((current - previous) / previous) * 100 : 0) : current - previous
    const flat = Number(change.toFixed(relative ? 1 : 3)) === 0
    const tone = setup || flat || !good ? 'flat' : (change > 0) === (good > 0) ? 'good' : 'bad'
    return h('span', { class: `pill ${tone}`, title: `Previous experiment: ${relative ? number(previous) : format(previous)}${setup ? `. Setup differs: ${setup}` : ''}` },
      flat ? 'No change' : `${change > 0 ? '+' : '−'}${relative ? `${Math.abs(change).toFixed(1)}%` : format(Math.abs(change))}`)
  }

  function renderKpis(now, before, setup) {
    const cell = (label, value, change, tail) => h('div', { class: 'kpi' }, h('label', {}, label),
      h('div', {}, h('strong', {}, value), change), tail, change && setup ? h('small', { title: setup }, 'Setup differs') : null)
    const p95 = (value, change) => h('div', { class: 'p95' }, h('span', {}, 'P95 ', h('b', {}, value)), change)
    const points = v => `${(v * 100).toFixed(1)} pp`
    fill('kpis',
      cell('Cases', number(now.total), delta(now.total, before?.total, { good: 0, format: number, setup })),
      cell('Overall pass rate', percent(now.passRate), delta(now.passRate, before?.passRate, { good: 1, format: points, setup })),
      cell('Critical failures', number(now.critical), delta(now.critical, before?.critical, { good: -1, format: number, setup })),
      cell('Median duration', seconds(now.duration), delta(now.duration, before?.duration, { good: -1, format: seconds, setup }),
        p95(seconds(now.durationP95), delta(now.durationP95, before?.durationP95, { good: -1, format: seconds, setup }))),
      cell('Median tokens', number(now.tokens), delta(now.tokens, before?.tokens, { good: -1, relative: true, setup }),
        p95(number(now.tokensP95), delta(now.tokensP95, before?.tokensP95, { good: -1, relative: true, setup }))),
      cell('Total tokens', number(now.totalTokens), null),
      (SET.metrics || []).map(metric => cell(`${metric.name} (mean)`, metricValue(metric, now.metrics[metric.id]),
        // Compared at the precision shown, so an invisible difference reads as no change.
        delta(shownAs(metric, now.metrics[metric.id]), shownAs(metric, before?.metrics[metric.id]),
          { good: 1, format: v => (metric.format === 'percent' ? points(v) : v.toFixed(2)), setup }))))
  }

  function renderMeta(batch, now) {
    const field = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value))
    const suites = new Set(batch.cases.map(M.groupOf)).size
    fill('metaFields',
      field('Dataset', `${SET.title} · ${suites} ${suites === 1 ? 'category' : 'categories'}`),
      field('Model', [...new Set(batch.runs.map(run => run.model).filter(Boolean))].join(', ') || 'Unknown'),
      field('Created', dateTime(batch.startedAt)),
      batch.base ? field('Based on', `${batch.base} · ${batch.reruns} ${batch.reruns === 1 ? 'case' : 'cases'} rerun at ${String(batch.gitCommit || '').slice(0, 7)}`) : null,
      field('Status', h('span', { class: `pill ${now.incomplete ? 'bad' : 'good'}` }, now.incomplete ? `${now.incomplete} incomplete` : 'Completed')))
  }

  // ---- Charts ----

  /** Line chart over batches. series: [{ name, color, values }]; `marked` is the batch to highlight. */
  function lineChart(batches, series, { width, height, min, max, ticks, format, endLabels, marked, titles, notes }) {
    const left = titles ? 62 : 50, right = endLabels ? 66 : 22, top = 12, bottom = titles ? 46 : 28
    const plotWidth = width - left - right, plotHeight = height - top - bottom
    const x = i => left + (batches.length === 1 ? plotWidth / 2 : (i * plotWidth) / (batches.length - 1))
    const y = value => top + plotHeight * (1 - (value - min) / (max - min || 1))
    // With a single batch every series shares one x, so the points are fanned out to stay readable.
    const offset = index => (batches.length === 1 ? (index - (series.length - 1) / 2) * 16 : 0)
    const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': series.map(line => `${line.name}: ${line.values.map(v => (Number.isFinite(v) ? format(v) : 'no data')).join(', ')}`).join('; ') })
    for (const tick of ticks) {
      svg.append(s('line', { x1: left, x2: width - right, y1: y(tick), y2: y(tick), class: 'grid' }),
        s('text', { x: left - 8, y: y(tick) + 3.5, 'text-anchor': 'end' }, format(tick, true)))
    }
    const label = batch => (batch.id.length > 16 ? `${batch.id.slice(0, 15)}…` : batch.id)
    const room = Math.max(...batches.map(batch => label(batch).length)) * 7 + 14
    const every = Math.ceil(batches.length / Math.max(1, Math.floor(plotWidth / room)))
    svg.append(s('line', { x1: left, x2: left, y1: top, y2: top + plotHeight, class: 'axis' }),
      s('line', { x1: left, x2: width - right, y1: top + plotHeight, y2: top + plotHeight, class: 'axis' }))
    batches.forEach((batch, i) => {
      if ((batches.length - 1 - i) % every) return
      // A name at either end stays inside the drawing.
      const half = (label(batch).length * 7) / 2
      const anchor = x(i) + half > width - 2 ? 'end' : x(i) - half < 2 ? 'start' : 'middle'
      svg.append(s('text', { x: anchor === 'end' ? width - 2 : x(i), y: top + plotHeight + 18, 'text-anchor': anchor }, label(batch)))
    })
    if (titles) {
      svg.append(s('text', { x: left + plotWidth / 2, y: height - 4, 'text-anchor': 'middle', class: 'axis-title' }, titles.x),
        s('text', { x: 14, y: top + plotHeight / 2, 'text-anchor': 'middle', transform: `rotate(-90 14 ${top + plotHeight / 2})`, class: 'axis-title' }, titles.y))
    }
    const selectedAt = batches.findIndex(batch => batch.id === marked)
    if (selectedAt >= 0 && batches.length > 1) svg.append(s('line', { x1: x(selectedAt), x2: x(selectedAt), y1: top, y2: top + plotHeight, class: 'marker' }))
    series.forEach((line, index) => {
      const points = line.values.map((v, i) => (Number.isFinite(v) ? [x(i) + offset(index), y(v)] : null))
      // A gap in the data breaks the line; a step between different setups is drawn dashed instead.
      const path = points.map((p, i) => (p ? `${points[i - 1] && !line.breaks?.[i] ? 'L' : 'M'}${p[0]},${p[1]}` : '')).join('')
      const across = points.map((p, i) => (p && points[i - 1] && line.breaks?.[i] ? `M${points[i - 1][0]},${points[i - 1][1]}L${p[0]},${p[1]}` : '')).join('')
      const present = points.filter(Boolean)
      svg.append(s('path', { d: path, fill: 'none', stroke: line.color, 'stroke-width': 2, 'stroke-dasharray': line.dash ? '6 4' : null }))
      if (across) svg.append(s('path', { d: across, fill: 'none', stroke: line.color, 'stroke-width': 2, 'stroke-dasharray': '6 4' }))
      for (const p of present) svg.append(s('circle', { cx: p[0], cy: p[1], r: 4, fill: line.color, class: 'point' }))
    })
    if (endLabels) {
      const last = series.map(line => ({ line, value: line.values.at(-1) })).filter(entry => Number.isFinite(entry.value))
      const places = M.spreadLabels(last.map(entry => y(entry.value)), 20, top + 6, top + plotHeight - 6)
      last.forEach((entry, i) => svg.append(
        s('rect', { x: width - right + 10, y: places[i] - 9, width: 52, height: 18, rx: 4, fill: entry.line.color }),
        s('text', { x: width - right + 36, y: places[i] + 4, 'text-anchor': 'middle', class: entry.line.ink ? 'end-label ink' : 'end-label' }, format(entry.value))))
    }
    const slot = batches.length === 1 ? plotWidth : plotWidth / (batches.length - 1)
    batches.forEach((batch, i) => svg.append(s('rect', {
      x: Math.max(left, x(i) - slot / 2), y: top, width: Math.min(slot, width - right - Math.max(left, x(i) - slot / 2)), height: plotHeight, class: 'hover',
      onmousemove: event => tooltip(event, [`${batch.id} · ${dateTime(batch.startedAt)}`, ...series.map(line => ({ color: line.color, text: `${line.name}: ${Number.isFinite(line.values[i]) ? format(line.values[i]) : 'no data'}` })), ...(notes?.[i] ? [notes[i]] : [])]),
      onmouseleave: () => tooltip(),
      onclick: () => selectBatch(batch.id),
    })))
    return svg
  }

  const evenTicks = (min, max, count) => Array.from({ length: count + 1 }, (_, i) => min + ((max - min) * i) / count)

  function sizeOf(id, fallback) {
    return Math.max(260, Math.round($(id).clientWidth || fallback))
  }

  /** For each shown batch, why it is only loosely comparable with the one before it. */
  const seams = shown => shown.map((batch, i) => (i ? M.setupDifferences(shown[i - 1], batch) : []))

  /** The categories a dataset run covers; differences are recorded per run. */
  const groupsOf = run => [...new Set(state.batches.flatMap(batch => batch.cases.filter(c => c.suite === run).map(M.groupOf)))]

  function describe(differences) {
    const reasons = new Map()
    for (const { suite, text } of differences) reasons.set(text, [...(reasons.get(text) || []), ...groupsOf(suite)])
    return [...reasons].map(([text, groups]) => {
      const named = SUITES.filter(entry => groups.includes(entry.id)).map(entry => entry.name)
      return `${text} (${named.length === SUITES.length ? 'all categories' : named.join(', ')})`
    }).join('; ')
  }

  /** One line per distinct reason, so a long history does not repeat itself. */
  function seamNotes(shown, between) {
    const reasons = new Map()
    between.forEach((list, i) => {
      if (!list.length) return
      const reason = describe(list)
      reasons.set(reason, [...(reasons.get(reason) || []), `${shown[i - 1].id} → ${shown[i].id}`])
    })
    return [...reasons].map(([reason, places]) => h('p', {},
      h('b', {}, `Dashed ${places.length > 3 ? `at ${places.length} places, latest ${places.at(-1)}` : places.join(', ')}: `), reason))
  }

  function renderTrend(shown, stats) {
    const visible = SUITES.filter(suite => !state.hidden.has(suite.id))
    const between = seams(shown)
    const series = visible.map(suite => ({
      ...suite, values: stats.map(x => (x.suites[suite.id] ? x.suites[suite.id].rate * 100 : null)),
      breaks: between.map(list => list.some(difference => groupsOf(difference.suite).includes(suite.id))),
    }))
    fill('trendSeams', seamNotes(shown, between))
    fill('trendLegend', SUITES.map(suite => h('button', {
      type: 'button', class: state.hidden.has(suite.id) ? 'off' : '', 'aria-pressed': String(!state.hidden.has(suite.id)),
      onclick: () => { state.hidden.has(suite.id) ? state.hidden.delete(suite.id) : state.hidden.add(suite.id); render() },
    }, h('span', { class: 'dot', style: `background:${suite.color}` }), suite.name)))
    if (!shown.length) {
      $('trendSub').textContent = 'Pass rate per category.'
      fill('trendSeams')
      fill('trend', h('p', { class: 'no-data' }, 'No experiment in this time range.'))
      return
    }
    const values = series.flatMap(line => line.values).filter(Number.isFinite)
    // The floor follows the weakest suite, on a round step so the grid reads cleanly.
    const lowest = values.length ? Math.max(0, Math.floor((Math.min(...values) - 5) / 10) * 10) : 0
    const step = lowest >= 60 ? 10 : 20
    const min = Math.floor(lowest / step) * step
    $('trendSub').textContent = shown.length === 1
      ? 'One experiment in this range — lines appear when there are more.'
      : `Pass rate per category across ${shown.length} experiments (click a point to select it).`
    fill('trend', lineChart(shown, series, { width: sizeOf('trend', 1200), height: Math.max(420, series.length * 24 + 100), titles: { x: 'Experiment (chronological)', y: 'Pass rate' }, min, max: 100, ticks: evenTicks(min, 100, (100 - min) / step), format: (v, axis) => (axis ? `${Math.round(v)}%` : `${v.toFixed(1)}%`), endLabels: true, marked: current().id, notes: between.map(list => (list.length ? `Dashed: ${describe(list)}` : null)) }))
  }

  function renderDimensions(now) {
    fill('dimensions', DIMENSIONS.filter(d => now.dimensions[d.id]).map(d => {
      const value = now.dimensions[d.id]
      return h('button', {
        type: 'button', class: 'dim', title: `${value.passed} of ${value.total} passed. Click to list the failures.`,
        onclick: () => { $('dimension').value = d.id; $('status').value = ''; state.page = 1; renderCases(); $('cases').scrollIntoView({ behavior: 'smooth' }) },
      }, h('span', {}, d.name), h('span', { class: 'bar' }, h('i', { style: `width:${value.rate * 100}%` })), h('b', {}, percent(value.rate)))
    }))
  }

  function renderDonut(now) {
    const radius = 52, circumference = 2 * Math.PI * radius
    const parts = [
      { name: 'Passed', value: now.passed, color: '#2c5a86' },
      { name: 'Failed', value: now.failed - now.critical, color: '#a5431f' },
      { name: 'Critical', value: now.critical, color: '#c4891c' },
    ]
    let start = 0
    const svg = s('svg', { viewBox: '0 0 140 140', role: 'img', 'aria-label': parts.map(p => `${p.name} ${p.value}`).join(', ') })
    for (const part of parts.filter(p => p.value)) {
      const length = (part.value / now.total) * circumference
      svg.append(s('circle', {
        cx: 70, cy: 70, r: radius, fill: 'none', stroke: part.color, 'stroke-width': 20, 'stroke-dasharray': `${Math.max(0, length - 1.5)} ${circumference}`, 'stroke-dashoffset': -start, transform: 'rotate(-90 70 70)',
        onmousemove: event => tooltip(event, [part.name, `${part.value} of ${now.total} cases`]), onmouseleave: () => tooltip(),
      }))
      start += length
    }
    svg.append(s('text', { x: 70, y: 70, 'text-anchor': 'middle', class: 'donut-total' }, number(now.total)), s('text', { x: 70, y: 87, 'text-anchor': 'middle' }, 'cases'))
    const row = (name, value, color) => h('li', {}, h('span', { class: 'square', style: `background:${color}` }), name, h('b', {}, `${percent(value / now.total)} (${number(value)})`))
    fill('donut', svg, h('ul', {},
      row('Pass', now.passed, parts[0].color), row('Fail', now.failed - now.critical, parts[1].color), row('Critical', now.critical, parts[2].color)))
  }

  // System prompt plus tool definitions, and the part of the input the provider served from its cache.
  const wholeNumber = value => (Number.isFinite(value) ? Math.round(value) : null)
  const percentPoints = value => (Number.isFinite(value) ? value * 100 : null)
  const sharePoints = value => (Number.isFinite(value) ? `${value.toFixed(1)}%` : '—')

  function renderSummary(now) {
    fill('summary', [
      ['Median duration', seconds(now.duration)],
      ['Input tokens (median)', number(now.inputTokens)],
      ['Output tokens (median)', number(now.outputTokens)],
      ['Requests per case', known(now.calls) ? String(+now.calls.toFixed(1)) : '—'],
      ['Fixed prompt per request (median characters)', number(wholeNumber(now.fixedChars))],
      ['Input read from cache', sharePoints(percentPoints(now.cacheShare))],
    ].map(([name, value]) => h('li', {}, h('span', {}, name), h('b', {}, value))))
  }

  // ---- What changed and known gaps ----

  /** Shows one case of one experiment in the case table's side panel. */
  function jump(batchId, key) {
    if (comparing() || current().id !== batchId) selectBatch(batchId)
    openCase(key)
    $('drawer').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  function renderChanges(batch, previous) {
    if (!previous) {
      $('changesSub').textContent = 'This is the first experiment.'
      fill('changes')
      return
    }
    const result = M.changes(previous, batch)
    const differences = M.setupDifferences(previous, batch)
    $('changesSub').textContent = `${previous.id} → ${batch.id} · a single run per case, so some flips are noise.`
    const list = (title, tone, items) => h('div', { class: `flips ${tone}` }, h('h3', {}, `${title} (${items.length})`),
      items.length ? h('ul', {}, items.sort(bySuite).map(item => h('li', {}, opener({}, () => jump(batch.id, item.key),
        h('b', {}, item.id), item.critical ? h('span', { class: 'tag' }, 'critical') : null, item.knownGap ? h('span', { class: 'tag' }, 'known gap') : null,
        h('span', {}, item.dimensions.map(dimensionName).join(', ')))))) : h('p', { class: 'sub' }, 'None.'))
    fill('changes',
      differences.length ? h('p', { class: 'notice' }, h('b', {}, 'Setup differs: '), describe(differences)) : null,
      result.skipped ? h('p', { class: 'sub' }, `${result.skipped} case${result.skipped === 1 ? ' was' : 's were'} left out because the case or its grading is not the same.`) : null,
      h('div', { class: 'flip-columns' }, list('Regressed', 'bad', result.regressed), list('Fixed', 'good', result.fixed)))
  }

  const GAP_COLUMNS = 12

  function renderGaps() {
    const batches = state.batches.slice(-GAP_COLUMNS)
    const rows = M.gapRows(batches).sort(bySuite)
    const passing = i => rows.filter(row => row.results[i] === 'pass').length
    const ran = i => rows.filter(row => row.results[i]).length
    $('gapsSub').textContent = rows.length
      ? `${rows.length} cases written to expose a known weakness in the app${state.batches.length > GAP_COLUMNS ? `, last ${GAP_COLUMNS} experiments` : ''}.${SET.summaryOnly ? '' : ' Click a result to open it.'}`
      : 'No case is marked as a known gap.'
    $('gapsTable').hidden = !rows.length
    fill('gapsTable', h('table', { class: 'matrix gap-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Case'), h('th', {}, 'Known gap'), batches.map(batch => h('th', { class: batch.id === current().id ? 'picked-column' : '' }, batch.id, h('small', {}, day(batch.startedAt)))))),
      h('tbody', {},
        rows.map(row => h('tr', {}, h('th', {}, row.id, h('small', {}, suiteName(row.group))), h('td', { class: 'gap-text' }, row.knownGap),
          row.results.map((result, i) => h('td', {}, result
            ? opener({ 'aria-label': `${row.id} in ${batches[i].id}: ${STATUS[result].label}` }, () => jump(batches[i].id, row.key), mark(result))
            : h('span', { class: 'score na' }, 'Not run'))))),
        h('tr', { class: 'total' }, h('th', {}, 'Passing'), h('td', {}), batches.map((batch, i) => h('td', {}, h('b', {}, `${passing(i)} / ${ran(i)}`)))))))
  }

  // ---- Experiments, cases, details ----

  const colorOf = id => EXPERIMENT_COLORS[state.selection.find(entry => entry.id === id)?.slot ?? 0]
  const dot = id => h('span', { class: 'dot', style: `background:${colorOf(id)}` })

  /** A checkbox that adds an experiment to the comparison or removes it. */
  function checkbox(batch, place) {
    const checked = state.selection.some(entry => entry.id === batch.id)
    const key = `${place}:${batch.id}`
    return h('input', {
      type: 'checkbox', 'data-key': key, checked, 'aria-label': `Compare ${batch.id}`,
      disabled: checked ? state.selection.length === 1 : state.selection.length >= M.MAX_COMPARED,
      onchange: () => {
        toggleExperiment(batch.id)
        document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus()
      },
    })
  }

  function renderPicker() {
    fill('pickerLabel', selected().map(batch => h('span', { class: 'picked' }, comparing() ? dot(batch.id) : null,
      comparing() ? batch.id : `${batch.id} · ${dateTime(batch.startedAt)}`)))
    fill('pickerList', h('p', { class: 'sub' }, `Select up to ${M.MAX_COMPARED} experiments to compare.`),
      [...state.batches].reverse().map(batch => h('label', {}, checkbox(batch, 'picker'),
        h('span', {}, batch.id), h('small', {}, dateTime(batch.startedAt)), h('b', {}, percent(M.stats(batch).passRate)))))
  }

  function renderExperiments() {
    const needle = $('experimentSearch').value.trim().toLowerCase()
    const list = [...state.batches].reverse().filter(batch => `${batch.id} ${batch.model} ${batch.gitCommit}`.toLowerCase().includes(needle))
    $('experimentsTitle').textContent = `Experiments (${state.batches.length})`
    fill('experimentList', list.map(batch => {
      const active = state.selection.some(entry => entry.id === batch.id)
      return h('tr', {
        class: active ? 'active' : '', title: `${batch.model || 'unknown model'} · ${String(batch.gitCommit || '').slice(0, 7)} · ${dateTime(batch.startedAt)}`,
        onclick: event => { if (!event.target.matches('input')) selectBatch(batch.id) },
      },
      h('td', {}, checkbox(batch, 'list')),
      h('td', {}, h('button', { type: 'button', title: 'Show only this experiment' }, active && comparing() ? dot(batch.id) : null, batch.id)),
      h('td', { class: 'num' }, percent(M.stats(batch).passRate)),
      h('td', { class: 'num' }, `${new Date(batch.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${clock(batch.startedAt)}`))
    }), list.length ? null : h('tr', {}, h('td', { colspan: 4, class: 'none' }, 'No experiment matches.')))
  }

  /** The selected experiments, oldest first. */
  const selected = () => state.batches.filter(batch => state.selection.some(entry => entry.id === batch.id))
  const comparing = () => state.selection.length > 1
  const current = () => selected()[0]
  const mark = status => h('span', { class: `pill ${status}` }, STATUS[status].label)
  const scoreOf = item => (item.dimensions.length ? `${item.dimensions.length - failedOf(item).length} / ${item.dimensions.length}` : '—')
  const usedTokens = item => (Number.isFinite(item.inputTokens) && Number.isFinite(item.outputTokens) ? item.inputTokens + item.outputTokens : null)

  function scoreCell(item, dimension) {
    if (!item.dimensions.includes(dimension)) return h('td', { class: 'score na', title: 'Not graded on this dimension' }, '—')
    const passed = item.graded && item.scores[dimension]?.value === 1
    return h('td', { class: `score ${passed ? 'ok' : 'no'}` }, passed ? '1' : '0')
  }

  const bySuite = (a, b) => SUITES.findIndex(x => x.id === M.groupOf(a)) - SUITES.findIndex(x => x.id === M.groupOf(b)) || a.id.localeCompare(b.id, 'en', { numeric: true })
  const filters = () => ({ status: $('status').value, suite: $('suite').value, dimension: $('dimension').value, query: $('query').value })

  /** Draws the current page of a case table and its pager. */
  function paginate(list, row, columns) {
    const pages = Math.max(1, Math.ceil(list.length / state.pageSize))
    state.page = Math.min(state.page, pages)
    const from = (state.page - 1) * state.pageSize
    fill('caseRows', list.slice(from, from + state.pageSize).map((entry, i) => row(entry, from + i + 1)),
      list.length ? null : h('tr', {}, h('td', { colspan: columns, class: 'none' }, 'No case matches these filters.')))
    $('caseCount').textContent = `${list.length} case${list.length === 1 ? '' : 's'}`
    const go = page => { state.page = page; renderCases(); $('caseRows').closest('.table-wrap').scrollTop = 0 }
    const arrow = (label, page, name) => h('button', { type: 'button', disabled: page < 1 || page > pages, 'aria-label': name, onclick: () => go(page) }, label)
    fill('pages', arrow('‹', state.page - 1, 'Previous page'),
      M.pageList(state.page, pages).map(page => (page === '…' ? h('span', {}, '…') : h('button', { type: 'button', class: page === state.page ? 'active' : '', 'aria-current': page === state.page ? 'page' : null, onclick: () => go(page) }, page))),
      arrow('›', state.page + 1, 'Next page'))
  }

  const rowAttributes = key => (SET.summaryOnly ? { class: 'static' } : {
    class: key === state.caseKey ? 'active' : '', tabindex: 0,
    onclick: () => openCase(key), onkeydown: event => { if (event.key === 'Enter') openCase(key) },
  })

  /** Something that opens a case, or only its contents where cases cannot be opened. */
  const opener = (attributes, onclick, ...children) => (SET.summaryOnly ? h('span', { class: 'static' }, ...children) : h('button', { type: 'button', ...attributes, onclick }, ...children))

  function resultCell(item) {
    if (!item) return h('td', { class: 'score na' }, 'Not run')
    const failed = failedOf(item).map(d => DIMENSIONS.find(x => x.id === d)?.short || d)
    return h('td', {}, mark(M.status(item)),
      failed.length ? h('small', { class: 'failed' }, failed.join(', ')) : null,
      h('small', {}, `${seconds(item.durationMs)} · ${tokens(item.inputTokens)} / ${tokens(item.outputTokens)}`))
  }

  function renderComparedCases() {
    const batches = selected()
    const all = M.compareCases(batches)
    $('casesTitle').textContent = 'Case results side by side'
    $('casesSub').textContent = `${all.length} cases · ${all.filter(row => row.changed).length} with different results`
    fill('caseHead', h('tr', {}, h('th', {}, '#'), h('th', {}, 'Case ID'), batches.map(batch => h('th', {}, dot(batch.id), batch.id)), h('th', {}, 'Difference')))
    paginate(M.filterRows(all, { ...filters(), diff: $('diff').value }).sort(bySuite), (row, position) => h('tr', rowAttributes(row.key),
      h('td', {}, position),
      h('td', { class: 'id' }, row.id, h('small', {}, suiteName(row.group))),
      row.entries.map(resultCell),
      h('td', {}, row.changed ? h('span', { class: 'changed' }, 'Changed') : h('span', { class: 'score na' }, 'Same'))), batches.length + 3)
  }

  /** Marks a case whose result replaced the one of the base batch. */
  function rerunChip(item) {
    if (!item.rerun) return null
    const { runs, passed, gitCommit } = item.rerun
    return h('span', { class: 'chip rerun', title: `Rerun at ${String(gitCommit || '').slice(0, 7)}: passed ${passed} of ${runs} ${runs === 1 ? 'run' : 'runs'}` }, 'rerun')
  }

  function renderCases() {
    $('diff').hidden = !comparing()
    if (comparing()) { renderComparedCases(); return }
    const batch = current()
    const stats = M.stats(batch)
    $('casesTitle').textContent = `Case results — ${batch.id} (${stats.total})`
    $('casesSub').textContent = `${stats.passed} passed · ${stats.failed} failed · ${stats.critical} critical`
    const list = M.filterCases(batch.cases, filters()).sort(bySuite)
    if (state.sort) list.sort((a, b) => ((a.durationMs ?? -1) - (b.durationMs ?? -1)) * state.sort)
    fill('caseHead', h('tr', {},
      h('th', {}, '#'), h('th', {}, 'Case ID'), h('th', {}, 'Category'), h('th', {}, 'Result'),
      h('th', { class: 'num', title: 'Dimensions passed' }, 'Score'),
      h('th', { class: 'num', 'aria-sort': state.sort ? (state.sort > 0 ? 'ascending' : 'descending') : 'none' },
        h('button', { type: 'button', onclick: () => { state.sort = state.sort === -1 ? 1 : -1; renderCases() } }, `Duration ${state.sort ? (state.sort > 0 ? '▲' : '▼') : '↕'}`)),
      h('th', { class: 'num' }, 'Tokens')))
    paginate(list, (item, position) => h('tr', rowAttributes(caseKey(item)),
      h('td', {}, position),
      h('td', {}, item.id, rerunChip(item)),
      h('td', {}, groupName(item)),
      h('td', {}, mark(M.status(item))),
      h('td', { class: 'num', title: failedOf(item).length ? `Failed: ${failedOf(item).map(dimensionName).join(', ')}` : 'All dimensions passed' }, scoreOf(item)),
      h('td', { class: 'num' }, seconds(item.durationMs)),
      h('td', { class: 'num', title: `${number(item.inputTokens)} in / ${number(item.outputTokens)} out` }, number(usedTokens(item)))), 7)
  }

  function traceLink(item, label, className) {
    if (!/^https?:\/\//.test(item.traceUrl || '')) return className ? null : '—'
    return h('a', { class: className, href: item.traceUrl, target: '_blank', rel: 'noopener', title: 'Opens the local Langfuse instance', onclick: event => event.stopPropagation() }, label)
  }

  function openCase(key) {
    if (key !== state.caseKey) state.node = 0
    state.caseKey = key
    renderCases()
    renderDrawer()
    $('drawer').scrollTop = 0
    if (window.innerWidth <= 1500) $('drawer').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  function block(title, content, { open = true, copy } = {}) {
    return h('details', { class: 'block', open },
      h('summary', {}, title, copy ? h('button', {
        type: 'button', class: 'copy', onclick: event => {
          event.preventDefault()
          navigator.clipboard?.writeText(copy).then(() => { event.target.textContent = 'Copied' }, () => { event.target.textContent = 'Copy failed' })
        },
      }, 'Copy') : null),
      content)
  }

  const meta = (label, value) => [h('dt', {}, label), h('dd', {}, value)]
  const failedOf = item => item.dimensions.filter(d => !M.passedDimension(item, d))
  const historyBlock = item => (item.history.length ? block(`Earlier conversation (${item.history.length} messages)`, h('div', { class: 'text' }, item.history.map(m => h('p', {}, h('b', {}, `${m.role}: `), m.content))), { open: false }) : null)
  const textBlock = (title, value) => block(title, h('pre', { class: 'text' }, value || '(empty reply)'), { copy: value })

  function reasons(item) {
    const reason = d => item.scores[d]?.comment || item.scores[`${d}_code`]?.comment || (item.graded ? 'No grader comment.' : `Not graded (outcome: ${item.outcome}).`)
    const failed = failedOf(item)
    return failed.length ? h('div', { class: 'reasons' }, h('h4', {}, 'Why it failed'), failed.map(d => h('p', {}, h('b', {}, `${dimensionName(d)}: `), reason(d)))) : null
  }

  // ---- Conversation and trace ----

  const textAt = (item, ref) => (ref === null || ref === undefined ? '' : item.texts[ref] ?? '')

  /** Tool arguments and results arrive as one-line JSON; they are indented for reading. */
  function readable(value) {
    if (!/^\s*[[{]/.test(value)) return value
    try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value }
  }

  const body = (value, code) => h('pre', { class: `text ${code ? 'code' : ''}` }, value || '(empty)')
  const section = (title, value, { open = true, code } = {}) => block(title, body(value, code), { open, copy: value })
  const ROLES = { system: 'System', developer: 'Developer', user: 'User', assistant: 'Assistant', tool: 'Tool result', tool_call: 'Tool call', tool_result: 'Tool result', note: 'Note' }

  /** One message: who spoke, what they said and the tools they asked for. */
  function bubble(role, { name, content, reasoning, toolCalls, extra, open = true }) {
    const code = role === 'tool' || role.startsWith('tool_')
    return h('details', { class: `message ${role}`, open },
      h('summary', {}, h('b', {}, ROLES[role] || role), name ? h('span', {}, name) : null, extra ? h('span', {}, extra) : null,
        h('small', {}, `${number(content.length)} characters`)),
      reasoning ? section('Reasoning', reasoning, { open: false }) : null,
      content || !toolCalls?.length ? body(code ? readable(content) : content, code) : null,
      (toolCalls || []).map(call => h('div', { class: 'call' }, h('h5', {}, `Tool call · ${call.name}`, call.id ? h('small', {}, call.id) : null), body(readable(call.arguments), true))))
  }

  const fromRequest = (item, raw, options = {}) => bubble(raw.role || 'assistant', {
    name: raw.name, content: textAt(item, raw.content), reasoning: textAt(item, raw.reasoning), extra: raw.toolCallId,
    toolCalls: raw.toolCalls?.map(call => ({ ...call, arguments: textAt(item, call.arguments) })), ...options,
  })

  function conversation(item) {
    if (!item.conversation) return h('p', { class: 'sub' }, 'This snapshot holds no conversation. Download the batch again to include it.')
    return h('div', { class: 'thread' }, item.conversation.map(m => bubble(m.role, { name: m.name, content: textAt(item, m.content) })))
  }

  function nodeDetail(item, node, index) {
    const facts = [
      ['Type', node.type], ['Model', node.model], ['Started', `+${seconds(node.startMs)}`], ['Duration', seconds(node.durationMs)],
      node.inputTokens !== null ? ['Tokens', `in ${number(node.inputTokens)} · out ${number(node.outputTokens)}`] : null,
      node.level && node.level !== 'DEFAULT' ? ['Level', node.level] : null, node.statusMessage ? ['Status', node.statusMessage] : null,
      index === 0 && item.sessionId ? ['Session', item.sessionId] : null,
    ].filter(fact => fact && fact[1])
    return [
      h('h4', {}, node.name),
      h('dl', {}, facts.flatMap(([label, value]) => meta(label, value))),
      index === 0 && Object.keys(item.scores).length ? block('Scores', h('ul', { class: 'scores' }, Object.entries(item.scores).map(([name, score]) =>
        h('li', {}, h('span', { class: `chip ${score.value === 1 ? 'ok' : 'no'}` }, `${name} ${score.value}`), h('span', {}, score.comment || ''))))) : null,
      node.messages ? [
        h('h5', { class: 'part' }, `Messages sent (${node.messages.length})`),
        node.messages.map(m => fromRequest(item, m, { open: m.role !== 'system' })),
        h('h5', { class: 'part' }, 'Reply'),
        node.reply ? fromRequest(item, node.reply, { extra: node.reply.finishReason ? `finish: ${node.reply.finishReason}` : null }) : section('Output', textAt(item, node.output)),
        block(`Tools offered (${node.tools.length})`, h('div', {}, node.tools.map(tool => section(tool.name, textAt(item, tool.definition), { open: false, code: true }))), { open: false }),
        section('Request parameters', textAt(item, node.params), { open: false, code: true }),
      ] : [
        node.input === null || node.input === undefined ? null : section('Input', readable(textAt(item, node.input)), { code: true }),
        node.reply ? fromRequest(item, node.reply) : section('Output', readable(textAt(item, node.output)), { code: true }),
      ],
      node.metadata === null ? null : section('Metadata', textAt(item, node.metadata), { open: false, code: true }),
    ].flat(Infinity).filter(Boolean)
  }

  /** The observations as a tree, with the chosen one shown beside it. */
  function traceView(item) {
    if (!item.trace) return [h('p', { class: 'sub' }, 'This snapshot holds no trace contents. Download the batch again to include them.'), traceLink(item, 'View in Langfuse ↗')]
    const total = Math.max(1, ...item.trace.map(node => (node.startMs || 0) + (node.durationMs || 0)))
    const depth = node => (node.parent === null ? 0 : 1 + depth(item.trace[node.parent]))
    // Children are listed under their parent, in the order they started.
    const order = parent => item.trace.flatMap((node, index) => (node.parent === parent ? [index, ...order(index)] : []))
    state.node = Math.min(state.node, item.trace.length - 1)
    const detail = h('div', { class: 'node' }, nodeDetail(item, item.trace[state.node], state.node))
    const rows = order(null).map(index => {
      const node = item.trace[index]
      return h('li', {}, h('button', {
        type: 'button', 'data-node': index, 'aria-current': index === state.node ? 'true' : null, style: `padding-left:${0.4 + depth(node) * 0.9}rem`,
        onclick: event => {
          state.node = index
          for (const other of event.currentTarget.closest('ul').querySelectorAll('button')) other.removeAttribute('aria-current')
          event.currentTarget.setAttribute('aria-current', 'true')
          detail.replaceChildren(...nodeDetail(item, node, index))
          detail.scrollTop = 0
        },
      },
      h('span', { class: `type ${String(node.type).toLowerCase()}` }, node.type), h('span', { class: 'step-name' }, node.name), h('b', {}, seconds(node.durationMs)),
      h('span', { class: 'timeline' }, h('i', { style: `margin-left:${((node.startMs || 0) / total) * 100}%;width:${Math.max(0.8, ((node.durationMs || 0) / total) * 100)}%` })),
      node.inputTokens !== null ? h('small', {}, `in ${number(node.inputTokens)} · out ${number(node.outputTokens)}`) : null,
      node.level === 'ERROR' || node.level === 'WARNING' ? h('small', { class: 'flag' }, node.level) : null))
    })
    return h('div', { class: 'trace' }, h('ul', { class: 'tree' }, rows), detail)
  }

  /** Drawer heading mark and tab contents for the case in one experiment. */
  /** What the case is graded against, dimension by dimension. */
  function expectedBlock(item) {
    if (!item.expected) return block('Expected output', h('p', { class: 'sub' }, 'Not in this snapshot. Download the batch again to include it.'))
    const points = ({ checks, lines = [] }) => [...checks.map(M.describeCheck), ...lines]
    return block('Expected output', h('div', { class: 'expected' }, item.expected.map(entry => [entry, entry]).map(([{ dimension, criterion, rubric }, entry]) => h('div', {},
      h('h5', {}, dimensionName(dimension)),
      points(entry).length ? h('ul', {}, points(entry).map(text => h('li', {}, text))) : null,
      criterion ? h('p', {}, h('b', {}, 'Judge criterion: '), criterion) : null,
      rubric ? h('details', {}, h('summary', {}, 'Judged by the LLM judge'), h('p', {}, rubric)) : null))),
    { copy: item.expected.map(entry => [dimensionName(entry.dimension), ...points(entry), entry.criterion || entry.rubric || ''].filter(Boolean).join('\n')).join('\n\n') })
  }

  /** What the knowledge base handed the model, with the passages that hold expected evidence marked. */
  function retrievalBlock(item) {
    if (!item.retrieval?.length) return null
    const turns = item.retrieval.map(({ turn, top, chunks }) => h('div', {},
      item.retrieval.length > 1 ? h('h5', {}, `Turn ${turn + 1}`) : null,
      chunks.map((chunk, index) => h('details', { class: `chunk ${chunk.evidence ? 'hit' : ''}` },
        h('summary', {}, h('b', {}, `#${index + 1}`), h('span', {}, chunk.document || 'unknown document'),
          chunk.evidence ? h('span', { class: 'chip ok' }, 'holds evidence') : null, index >= (top || chunks.length) ? h('span', {}, 'not given to the model') : null,
          h('small', {}, Number.isFinite(chunk.score) ? `score ${chunk.score.toFixed(3)}` : '')),
        h('pre', { class: 'text' }, textAt(item, chunk.text))))))
    return block(`Retrieved passages (${item.retrieval.reduce((total, turn) => total + turn.chunks.length, 0)})`, h('div', { class: 'retrieval' }, turns))
  }

  function singleCase(item) {
    if (state.tab !== 'overview') return [traceLink(item, 'View in Langfuse ↗', 'outline'), [state.tab === 'trace' ? traceView(item) : conversation(item)]]
    const failed = failedOf(item)
    return [traceLink(item, 'View in Langfuse ↗', 'outline'), [
      h('dl', {},
        meta('Experiment', current().id), meta('Category', groupName(item)),
        meta('Result', mark(M.status(item))), meta('Score', `${scoreOf(item)} dimensions`),
        meta('Duration', seconds(item.durationMs)), meta('Tokens', `${number(usedTokens(item))} (in ${number(item.inputTokens)} · out ${number(item.outputTokens)})`),
        item.graded && item.outcome === 'completed' ? null : meta('Outcome', item.graded ? item.outcome : 'not graded'),
        (SET.metrics || []).filter(metric => Number.isFinite(item.metrics?.[metric.id])).flatMap(metric => meta(metric.name, metricValue(metric, item.metrics[metric.id]))),
        item.knownGap ? meta('Known gap', item.knownGap) : null),
      reasons(item),
      textBlock('Input', item.input),
      expectedBlock(item),
      textBlock('Model output', item.output),
      block('Dimension results', h('div', { class: 'chips' }, item.dimensions.map(d => {
        const passed = !failed.includes(d)
        return h('span', { class: `chip ${passed ? 'ok' : 'no'}`, title: item.scores[d]?.comment }, `${dimensionName(d)} ${passed ? '1 ✓' : '0 ✕'}`)
      }))),
      retrievalBlock(item),
      historyBlock(item),
    ]]
  }

  /** The same case in each selected experiment: scores side by side, then each reply. */
  function comparedCase(row) {
    const columns = selected().map((batch, i) => ({ batch, item: row.entries[i] }))
    const present = columns.filter(column => column.item)
    const run = ({ batch, item }, content) => h('section', { class: 'run', style: `border-left-color:${colorOf(batch.id)}` },
      h('h4', {}, dot(batch.id), batch.id, ' ', item ? mark(M.status(item)) : null), item ? content(item) : h('p', { class: 'sub' }, 'Not run in this experiment.'))
    const tag = h('span', { class: row.changed ? 'changed' : 'score na' }, row.changed ? 'Changed' : 'Same')
    if (state.tab !== 'overview') {
      // A conversation or trace is read one experiment at a time.
      const shown = present.find(column => column.batch.id === state.traceRun) || present[0]
      const chooser = h('div', { class: 'segments runs', role: 'group', 'aria-label': 'Experiment shown' }, present.map(({ batch }) => h('button', {
        type: 'button', 'aria-pressed': String(batch === shown.batch), onclick: () => { state.traceRun = batch.id; state.node = 0; renderDrawer() },
      }, dot(batch.id), batch.id)))
      return [tag, [chooser, state.tab === 'trace' ? traceView(shown.item) : conversation(shown.item)]]
    }
    const dimensions = DIMENSIONS.filter(d => present.some(({ item }) => item.dimensions.includes(d.id)))
    const line = (label, cell) => h('tr', {}, h('th', {}, label), columns.map(({ item }) => (item ? cell(item) : h('td', { class: 'score na' }, '—'))))
    const first = present[0].item
    // A case can be reworded between experiments; then each reply is shown with its own input.
    const sameInput = present.every(({ item }) => item.input === first.input)
    const sameCase = present.every(({ item }) => JSON.stringify(item.expected) === JSON.stringify(first.expected))
    return [tag, [
      h('div', { class: 'table-wrap' }, h('table', { class: 'matrix' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), columns.map(({ batch }) => h('th', {}, dot(batch.id), batch.id)))),
        h('tbody', {},
          dimensions.map(d => line(d.name, item => scoreCell(item, d.id))),
          (SET.metrics || []).map(metric => line(metric.name, item => h('td', {}, metricValue(metric, item.metrics?.[metric.id])))),
          line('Duration', item => h('td', {}, seconds(item.durationMs))),
          line('Tokens in / out', item => h('td', {}, `${tokens(item.inputTokens)} / ${tokens(item.outputTokens)}`)),
          line('Trace', item => h('td', {}, traceLink(item, 'Open ↗')))))),
      sameInput ? [historyBlock(first), textBlock('Input', first.input)]
        : h('p', { class: 'sub' }, 'The input differs between these experiments.'),
      sameCase ? expectedBlock(first) : null,
      columns.map(column => run(column, item => [
        sameInput ? null : textBlock('Input', item.input),
        sameCase ? null : expectedBlock(item),
        textBlock('Output', item.output),
        reasons(item),
        retrievalBlock(item),
      ].filter(Boolean))),
    ]]
  }

  function renderDrawer() {
    const found = SET.summaryOnly ? null : comparing()
      ? M.compareCases(selected()).find(row => row.key === state.caseKey)
      : current().cases.find(c => caseKey(c) === state.caseKey)
    $('drawer').hidden = !found
    state.expanded = state.expanded && Boolean(found)
    $('drawer').classList.toggle('expanded', state.expanded)
    $('columns').classList.toggle('with-drawer', Boolean(found))
    if (!found) return
    const [action, body] = comparing() ? comparedCase(found) : singleCase(found)
    const tab = (id, label) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.tab === id), onclick: () => { state.tab = id; renderDrawer() } }, label)
    fill('drawer',
      h('div', { class: 'drawer-head' }, h('h2', {}, `Case details — ${found.id}`), h('div', { class: 'actions' }, action,
        h('button', { type: 'button', class: 'outline expand', 'aria-pressed': String(state.expanded), onclick: () => { state.expanded = !state.expanded; renderDrawer() } }, state.expanded ? 'Collapse' : 'Expand'),
        h('button', { type: 'button', class: 'close', 'aria-label': 'Close case details', onclick: () => { state.caseKey = null; renderCases(); renderDrawer() } }, '✕'))),
      h('div', { class: 'tabs', role: 'tablist' }, tab('overview', 'Overview'), tab('conversation', 'Conversation'), tab('trace', 'Model trace')),
      body.flat(Infinity).filter(Boolean))
  }

  // ---- Comparison ----

  function renderComparison() {
    const batches = selected()
    const stats = batches.map(M.stats)
    const [base] = stats
    /** One summary row; `good` says which direction is an improvement (0 = neither). */
    const metric = (label, read, format, good, points) => h('tr', {}, h('th', {}, label), stats.map((x, i) => {
      const value = read(x), from = read(base)
      let change = null
      if (i && good && Number.isFinite(value) && Number.isFinite(from)) {
        const by = value - from
        const tone = by === 0 ? 'flat' : (by > 0) === (good > 0) ? 'good' : 'bad'
        change = h('small', { class: `change ${tone}` }, by === 0 ? 'No change' : `${by > 0 ? '▲ +' : '▼ −'}${points ? `${Math.abs(by).toFixed(1)} pp` : format(Math.abs(by))}`)
      }
      return h('td', {}, h('b', {}, format(value)), change)
    }))
    fill('compareSummary', h('table', { class: 'matrix' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), batches.map((batch, i) => h('th', {}, dot(batch.id), batch.id,
        h('small', {}, `${dateTime(batch.startedAt)} · ${String(batch.gitCommit || '').slice(0, 7)}${i ? '' : ' · reference'}`))))),
      h('tbody', {},
        scoreRows(batches),
        metric('Critical case failures', x => x.critical, number, -1),
        metric('Case duration (median)', x => x.duration, seconds, -1),
        metric('Case duration (P95)', x => x.durationP95, seconds, -1),
        metric('Input tokens (median)', x => x.inputTokens, number, -1),
        metric('Output tokens (median)', x => x.outputTokens, number, -1),
        metric('Tokens per case (P95)', x => x.tokensP95, number, -1),
        metric('Fixed prompt per request (median characters)', x => wholeNumber(x.fixedChars), number, -1),
        metric('Input read from cache', x => percentPoints(x.cacheShare), sharePoints, 1, true),
        (SET.metrics || []).map(m => metric(`${m.name} (mean)`, x => x.metrics[m.id], v => metricValue(m, v), 1)))))
    fill('compareSetup', batches.slice(1).map(batch => {
      const differences = M.setupDifferences(batches[0], batch)
      return differences.length ? h('p', { class: 'notice' }, h('b', {}, `${batch.id} differs from the reference: `), describe(differences)) : null
    }))
    const bars = (groups, key) => groups.filter(group => stats.some(x => x[key][group.id])).map(group => h('div', { class: 'group' },
      h('span', {}, group.name),
      h('div', {}, batches.map((batch, i) => {
        const value = stats[i][key][group.id]
        return h('div', { class: 'series', title: `${batch.id}: ${value ? `${value.passed} of ${value.total} passed` : 'no data'}` },
          h('span', { class: 'bar' }, h('i', { style: `width:${(value?.rate || 0) * 100}%;background:${colorOf(batch.id)}` })),
          h('b', {}, value ? percent(value.rate) : '—'))
      }))))
    const legend = () => h('div', { class: 'legend' }, batches.map(batch => h('span', {}, dot(batch.id), batch.id)))
    fill('compareSuites', bars(SUITES, 'suites'), legend())
    fill('compareDimensions', bars(DIMENSIONS, 'dimensions'), legend())
  }

  /** Rows of cases passed, overall and per dimension, one cell per batch. */
  const scoreRows = batches => M.scorecard(batches, DIMENSIONS).map(row => h('tr', { class: row.id === 'overall' ? 'score overall' : 'score' },
    h('th', {}, row.name),
    row.cells.map(cell => {
      if (!cell) return h('td', {}, '—')
      const flat = Math.abs(cell.delta) < 0.0005
      return h('td', {}, h('b', {}, `${cell.passed}/${cell.total}`), h('span', {}, percent(cell.rate)),
        cell.delta === null ? null : h('small', { class: `change ${flat ? 'flat' : cell.delta > 0 ? 'good' : 'bad'}` },
          flat ? 'No change' : `${cell.delta > 0 ? '▲ +' : '▼ −'}${Math.abs(cell.delta * 100).toFixed(1)} pp`))
    })))

  /** The single experiment view runs across the page; a comparison shows these as rows of its own table. */
  function renderScorecard() {
    const rows = M.scorecard([current()], DIMENSIONS)
    const tone = row => (row.id === 'overall' ? 'overall' : '')
    fill('scorecard', h('table', {},
      h('thead', {}, h('tr', {}, rows.map(row => h('th', { class: tone(row) }, row.name)))),
      h('tbody', {}, h('tr', {}, rows.map(({ cells: [cell], ...row }) => h('td', { class: tone(row) },
        h('b', {}, `${cell.passed}/${cell.total}`), h('span', {}, percent(cell.rate)),
        h('div', { class: 'bar' }, h('i', { style: `width:${cell.rate * 100}%` }))))))))
  }

  // ---- Page ----

  function renderOverview() {
    const batch = current()
    const index = state.batches.indexOf(batch)
    const earlier = index > 0 ? state.batches[index - 1] : null
    const previous = earlier ? M.stats(earlier) : null
    const setup = earlier ? describe(M.setupDifferences(earlier, batch)) : ''
    const custom = state.range === 'custom'
    $('customRange').hidden = !custom
    for (const button of $('rangeButtons').children) button.setAttribute('aria-pressed', String(button.dataset.range === state.range))
    const shown = M.inRange(state.batches, custom ? { from: state.from, to: state.to } : { days: Number(state.range) })
    const stats = shown.map(M.stats)
    const now = M.stats(batch)
    renderMeta(batch, now)
    renderKpis(now, previous, setup)
    renderSummary(now)
    renderChanges(batch, earlier)
    renderGaps()
    renderTrend(shown, stats)
    renderDimensions(now)
    renderDonut(now)
  }

  function render() {
    // Charts measure their own width, so a section is shown before it is drawn.
    for (const id of ['metaFields', 'kpis', 'scorecardCard', 'charts', 'diagnostics']) $(id).hidden = comparing()
    $('compare').hidden = !comparing()
    if (comparing()) renderComparison()
    else {
      renderOverview()
      renderScorecard()
    }
    renderPicker()
    renderExperiments()
    renderCases()
    renderDrawer()
    const link = selected().at(-1).runs[0]?.experimentUrl
    $('langfuseLink').hidden = !/^https?:\/\//.test(link || '')
    if (!$('langfuseLink').hidden) $('langfuseLink').href = new URL(link).origin + new URL(link).pathname.replace(/\/experiments.*$/, '')
  }

  /** Applies a new selection, keeping the open case if it still exists, otherwise opening the first one worth reading. */
  function show(selection) {
    state.selection = selection
    state.page = 1
    if (!comparing()) $('diff').value = ''
    const rows = M.compareCases(selected()).sort(bySuite)
    if (!rows.some(row => row.key === state.caseKey)) {
      state.caseKey = rows.find(row => (comparing() ? row.changed : M.status(row.entries[0]) !== 'pass'))?.key || null
    }
    tooltip()
    render()
  }

  const selectBatch = id => show([{ id, slot: 0 }])
  const toggleExperiment = id => show(M.toggleSelection(state.selection, id))

  function start() {
    state.batches = M.buildBatches(window.EVAL_SNAPSHOTS || [])
    SUITES = M.suiteList(state.batches, SET.groups)
    if (!state.batches.length) {
      $('content').hidden = true
      $('empty').hidden = false
      $('empty').textContent = `No snapshot for ${SET.title} yet. Download one with: electron evals/dashboard/download.cjs ${SET.id} <batch>`
      return
    }
    const downloaded = (window.EVAL_SNAPSHOTS || []).map(x => x.downloadedAt).sort().at(-1)
    $('snapshotBadge').textContent = `Snapshot ${dateTime(downloaded)}`
    $('sideFoot').textContent = `${state.batches.length} experiment${state.batches.length === 1 ? '' : 's'}`
    fill('suite', h('option', { value: '' }, 'All categories'), SUITES.map(x => h('option', { value: x.id }, x.name)))
    fill('dimension', h('option', { value: '' }, 'All dimensions'), DIMENSIONS.map(d => h('option', { value: d.id }, `Failed: ${d.name}`)))
    // composedPath still includes the picker after a click redraws the list inside it.
    if (SET.summaryOnly) $('query').placeholder = 'Search case ID…'
    document.addEventListener('click', event => { if (!event.composedPath().includes($('picker'))) $('picker').open = false })
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      $('picker').open = false
      if (state.expanded) { state.expanded = false; renderDrawer() }
    })
    for (const button of $('rangeButtons').children) button.addEventListener('click', () => { state.range = button.dataset.range; render() })
    for (const id of ['from', 'to']) $(id).addEventListener('change', event => { state[id] = event.target.value; render() })
    for (const id of ['status', 'suite', 'dimension', 'diff', 'query']) $(id).addEventListener(id === 'query' ? 'input' : 'change', () => { state.page = 1; renderCases() })
    $('pageSize').addEventListener('change', event => { state.pageSize = Number(event.target.value); state.page = 1; renderCases() })
    $('experimentSearch').addEventListener('input', renderExperiments)
    let timer
    window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(render, 150) })
    selectBatch(state.batches.at(-1).id)
  }

  /** The suite named in the address, else the one last viewed, else the first. */
  function chooseSuite(sets) {
    const asked = new URLSearchParams(location.search).get('suite')
    let remembered = null
    try { remembered = localStorage.getItem('evalSuite') } catch {}
    return sets.find(set => set.id === asked) || sets.find(set => set.id === remembered) || sets[0]
  }

  const sets = [...(window.EVAL_SUITES || [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
  SET = chooseSuite(sets) || { id: '', title: 'any suite', files: [], dimensions: [] }
  DIMENSIONS = SET.dimensions || []
  fill('suiteSet', sets.map(set => h('option', { value: set.id, selected: set.id === SET.id }, set.title)))
  // Each suite is read separately, so switching reloads the page with only that suite's data.
  $('suiteSet').addEventListener('change', event => {
    try { localStorage.setItem('evalSuite', event.target.value) } catch {}
    location.search = `?suite=${encodeURIComponent(event.target.value)}`
  })
  $('subtitle').textContent = SET.description || 'Agent evaluation'

  // Snapshots are plain scripts so the page also works when opened straight from disk.
  Promise.all(SET.files.map(file => new Promise(resolve => {
    document.body.append(h('script', { src: file.split('/').map(encodeURIComponent).join('/'), onload: resolve, onerror: resolve }))
  }))).then(start)
})()
