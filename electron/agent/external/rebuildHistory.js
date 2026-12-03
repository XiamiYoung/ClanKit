/** Bounded reconstruction of an external agent session. */
const REBUILD_LIMIT = 48000
const RECENT_LIMIT = 16000
const BATCH_LIMIT = 12000
const SUMMARY_LIMIT = 12000
const SYSTEM = 'Summarize the earlier conversation faithfully. Preserve the user goal, constraints, decisions, names, numbers, file paths, completed actions and unfinished work. Do not invent facts. Preserve uncertainty. Output only the summary.'

const fileDescription = file => {
  const label = [file.name, file.path, file.type].filter(Boolean).join(' | ') || 'unnamed attachment'
  return `[Attachment: ${label}${file.type === 'image' ? '; image content unavailable in summary' : ''}]`
}
const cost = entry => entry.text.length + (entry.attachments || []).reduce((sum, file) =>
  sum + (file.type === 'image' ? 12000 : file.type === 'text' ? (file.content || '').length : fileDescription(file).length), 0)

async function summarizeRebuild({ input, summarize, cancelled }) {
  const entries = input.entries || []
  if (entries.reduce((sum, entry) => sum + cost(entry), 0) <= REBUILD_LIMIT) return null
  if (typeof summarize !== 'function') throw new Error('Conversation history is too long to restore. Configure a utility model and try again.')
  let cut = entries.length
  let recentCost = 0
  while (cut > 0 && recentCost + cost(entries[cut - 1]) <= RECENT_LIMIT) recentCost += cost(entries[--cut])
  if (cut === entries.length) throw new Error('The latest message or its attachments are too large to restore. Reduce their size and try again.')
  const older = entries.slice(0, cut)
  const recent = entries.slice(cut)
  const files = older.flatMap(entry => entry.attachments || [])
  const fileList = files.map(fileDescription).join('\n')
  if (fileList.length > SUMMARY_LIMIT) throw new Error('The older attachment list is too large to restore. Reduce it and try again.')
  const source = older.map(entry => [entry.text, ...(entry.attachments || []).map(file =>
    `${fileDescription(file)}${file.type === 'text' && file.content ? `\n${file.content}` : ''}`)].join('\n')).join('\n\n')
  let summary = ''
  for (let start = 0; start < source.length; start += BATCH_LIMIT) {
    if (cancelled?.()) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' })
    const prompt = `${summary ? `Existing summary:\n${summary}\n\n` : ''}Earlier conversation segment:\n${source.slice(start, start + BATCH_LIMIT)}`
    const output = await summarize({ system: SYSTEM, prompt, requireComplete: true })
    if (typeof output !== 'string' || !output.trim() || output.length > SUMMARY_LIMIT) throw new Error('Could not produce a complete history summary. Check the utility model and try again.')
    summary = output.trim()
  }
  if (cancelled?.()) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' })
  return {
    text: [input.intro, `[Summary of earlier conversation; details may be omitted]\n${summary}`,
      fileList && `[Earlier attachments; their original contents are not included]\n${fileList}`,
      '[Recent conversation, verbatim]', ...recent.map(entry => entry.text)].filter(Boolean).join('\n\n'),
    attachments: recent.flatMap(entry => entry.attachments || []),
  }
}

module.exports = { summarizeRebuild }
