/**
 * A chat database as the first release wrote it (commit b145f71), so an item can start from old data
 * and let the production store upgrade it.
 */
const LEGACY_SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  id                              TEXT PRIMARY KEY,
  title                           TEXT NOT NULL DEFAULT '',
  icon                            TEXT,
  type                            TEXT NOT NULL DEFAULT 'chat' CHECK(type IN ('chat','analysis')),
  system_agent_id                 TEXT,
  user_agent_id                   TEXT,
  provider                        TEXT,
  model                           TEXT,
  usage                           TEXT,
  context_metrics                 TEXT,
  per_agent_context_metrics       TEXT,
  last_context_snapshot           TEXT,
  is_group_chat                   INTEGER NOT NULL DEFAULT 0,
  group_agent_ids                 TEXT NOT NULL DEFAULT '[]',
  group_agent_overrides           TEXT NOT NULL DEFAULT '{}',
  group_audience_mode             TEXT NOT NULL DEFAULT 'auto',
  group_audience_agent_ids        TEXT NOT NULL DEFAULT '[]',
  working_path                    TEXT,
  coding_mode                     INTEGER NOT NULL DEFAULT 0,
  coding_provider                 TEXT NOT NULL DEFAULT 'claude-code',
  permission_mode                 TEXT NOT NULL DEFAULT 'inherit',
  chat_allow_list                 TEXT NOT NULL DEFAULT '[]',
  chat_danger_overrides           TEXT NOT NULL DEFAULT '[]',
  max_agent_rounds                INTEGER,
  auto_title_eligible             INTEGER NOT NULL DEFAULT 0,
  auto_title_locked               INTEGER NOT NULL DEFAULT 0,
  auto_title_attempt_count        INTEGER NOT NULL DEFAULT 0,
  analysis_target_agent_id        TEXT,
  is_pinned                       INTEGER NOT NULL DEFAULT 0,
  mode                            TEXT NOT NULL DEFAULT 'chat',
  mode_transitions                TEXT NOT NULL DEFAULT '[]',
  mode_transition_pending         TEXT,
  productivity_mode_notice_shown  INTEGER NOT NULL DEFAULT 0,
  created_at                      INTEGER NOT NULL,
  updated_at                      INTEGER NOT NULL,
  last_message_at                 INTEGER
);
CREATE INDEX IF NOT EXISTS idx_chats_last_message_at ON chats(last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_chats_pinned          ON chats(is_pinned, last_message_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  chat_id         TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK(role IN ('user','assistant')),
  content         TEXT NOT NULL DEFAULT '',
  segments        TEXT NOT NULL DEFAULT '[]',
  ts              INTEGER NOT NULL,
  created_at      INTEGER,
  duration_ms     INTEGER,
  user_agent_id   TEXT,
  agent_id        TEXT,
  agent_name      TEXT,
  is_error        INTEGER NOT NULL DEFAULT 0,
  error_detail    TEXT,
  error_code      TEXT,
  plan_data       TEXT,
  plan_state      TEXT,
  token_usage     TEXT,
  long_blobs      TEXT,
  text_for_search TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages(chat_id, ts);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  text_for_search,
  content='messages',
  content_rowid='rowid',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS msg_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text_for_search) VALUES (new.rowid, new.text_for_search);
END;
CREATE TRIGGER IF NOT EXISTS msg_fts_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text_for_search) VALUES ('delete', old.rowid, old.text_for_search);
END;
CREATE TRIGGER IF NOT EXISTS msg_fts_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text_for_search) VALUES ('delete', old.rowid, old.text_for_search);
  INSERT INTO messages_fts(rowid, text_for_search) VALUES (new.rowid, new.text_for_search);
END;

CREATE TABLE IF NOT EXISTS chat_tree (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  tree_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`

/** `Database` is the sqlite constructor, passed in because tests and the app use different builds. */
function writeLegacyChat(Database, file, chat, messages, now = Date.now()) {
  const db = new Database(file)
  db.exec(LEGACY_SCHEMA)
  db.prepare('INSERT INTO chats (id, title, system_agent_id, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(chat.id, chat.title, chat.agentId, now, now, now)
  const insert = db.prepare('INSERT INTO messages (id, chat_id, role, content, ts, created_at, agent_id, text_for_search) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  messages.forEach((message, index) => {
    const at = now - (messages.length - index) * 1000
    insert.run(`${chat.id}-old-${index}`, chat.id, message.role, message.content, at, at, message.role === 'assistant' ? chat.agentId : null, message.content)
  })
  db.exec('PRAGMA user_version = 1')
  db.close()
}

module.exports = { writeLegacyChat }
