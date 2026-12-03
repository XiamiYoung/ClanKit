import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { writeLegacyChat } = require('../driver/legacyChat.cjs')
const { DatabaseSync } = require('node:sqlite')
const path = require('path')
const os = require('os')
const fs = require('fs')

describe('writeLegacyChat', () => {
  it('writes a first-release database without the columns added later', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-')), 'chats.db')
    writeLegacyChat(DatabaseSync, file, { id: 'c1', title: 'Old', agentId: 'helper' }, [
      { role: 'user', content: 'Which crate is it?' },
      { role: 'assistant', content: 'Crate Q-17.' },
    ], 1700000000000)
    const db = new DatabaseSync(file)
    const columns = table => db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)
    expect(columns('messages')).not.toContain('compaction')
    expect(columns('messages')).not.toContain('hidden')
    expect(columns('chats')).not.toContain('running_summary')
    expect(db.prepare('PRAGMA user_version').get().user_version).toBe(1)
    const rows = db.prepare('SELECT role, content, agent_id, ts FROM messages ORDER BY ts').all()
    expect(rows.map(r => [r.role, r.content, r.agent_id])).toEqual([['user', 'Which crate is it?', null], ['assistant', 'Crate Q-17.', 'helper']])
    expect(rows[1].ts).toBeGreaterThan(rows[0].ts)
    expect(db.prepare("SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH 'crate'").get().n).toBe(2)
    db.close()
  })
})
