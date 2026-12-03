/**
 * Which native session each external member of a chat continues, and what it has already been sent.
 * Stored in {DATA_DIR}/external-sessions.json; the tools keep the transcripts themselves.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const FILE = 'external-sessions.json'
const KEY_FILE = '.external-mcp-fingerprint-key'

function mcpFingerprint(dataDir, servers) {
  if (!servers?.length) return null
  fs.mkdirSync(dataDir, { recursive: true })
  const file = path.join(dataDir, KEY_FILE)
  let key
  try { key = fs.readFileSync(file) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const temp = path.join(dataDir, `${KEY_FILE}.${crypto.randomUUID()}.tmp`)
    fs.writeFileSync(temp, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 })
    try { fs.linkSync(temp, file) } catch (linkError) { if (linkError.code !== 'EEXIST') throw linkError }
    finally { fs.unlinkSync(temp) }
    key = fs.readFileSync(file)
  }
  if (key.length !== 32) throw new Error('Invalid external session fingerprint key')
  return crypto.createHmac('sha256', key).update(JSON.stringify(servers)).digest('hex')
}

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

module.exports = { createSessionStore, mcpFingerprint }
