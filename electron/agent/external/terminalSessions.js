// Recently closed supervised terminals may leave a Codex writer alive briefly in its shared daemon.
const sessions = new Map()
const RELEASE_WINDOW_MS = 120000

function opened(sessionId) {
  const record = { closedAt: null }
  const records = sessions.get(sessionId) || new Set()
  records.add(record)
  sessions.set(sessionId, records)
  return record
}
function closed(sessionId, record) {
  if (sessions.get(sessionId)?.has(record)) record.closedAt = Date.now()
}
function retryDeadline(sessionId) {
  const records = sessions.get(sessionId)
  if (!records?.size || [...records].some(record => !record.closedAt)) return 0
  const deadline = Math.max(...[...records].map(record => record.closedAt)) + RELEASE_WINDOW_MS
  if (Date.now() >= deadline) { sessions.delete(sessionId); return 0 }
  return deadline
}
function released(sessionId, record) {
  if (!record) return sessions.delete(sessionId)
  const records = sessions.get(sessionId)
  records?.delete(record)
  if (!records?.size) sessions.delete(sessionId)
}

module.exports = { opened, closed, retryDeadline, released }
