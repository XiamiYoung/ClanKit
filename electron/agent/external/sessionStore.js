/**
 * Which native session each external member of a chat continues, and what it has already been sent.
 * Stored in {DATA_DIR}/external-sessions.json; the tools keep the transcripts themselves.
 */
const fs = require('fs')
const path = require('path')

const FILE = 'external-sessions.json'

function createSessionStore(dataDir) {
  const file = path.join(dataDir, FILE)

  const read = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { return {} }
  }
  const write = data => {
    const tmp = `${file}.tmp`
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
    fs.renameSync(tmp, file)
  }

  return {
    get(chatId, agentId) {
      return read()[chatId]?.[agentId] || null
    },
    set(chatId, agentId, record) {
      const data = read()
      data[chatId] = { ...data[chatId], [agentId]: record }
      write(data)
    },
    removeChat(chatId) {
      const data = read()
      if (!data[chatId]) return
      delete data[chatId]
      write(data)
    },
  }
}

module.exports = { createSessionStore }
