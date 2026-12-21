const path = require('node:path');
const { buildReactionMapFromRows, groupReactions, formatMessageRow } = require('./normalize');

function createSqliteAdapter(options = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const dbPath =
    options.dbPath ||
    (process.env.VERCEL
      ? path.join('/tmp', 'chat.db')
      : path.join(__dirname, '..', '..', 'chat.db'));

  const sqliteDb = new DatabaseSync(dbPath);

  sqliteDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      secret_token TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      text TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      reply_to_id INTEGER,
      reply_to_username TEXT,
      reply_to_text TEXT
    );

    CREATE TABLE IF NOT EXISTS reactions (
      message_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      emoji TEXT NOT NULL,
      PRIMARY KEY (message_id, username, emoji)
    );

    CREATE INDEX IF NOT EXISTS idx_reactions_message_id ON reactions(message_id);
  `);

  // Safe migration for existing SQLite databases created before replies
  const msgCols = sqliteDb.prepare('PRAGMA table_info(messages)').all();
  const colNames = new Set(msgCols.map((c) => c.name));
  if (!colNames.has('reply_to_id')) {
    sqliteDb.exec('ALTER TABLE messages ADD COLUMN reply_to_id INTEGER');
  }
  if (!colNames.has('reply_to_username')) {
    sqliteDb.exec('ALTER TABLE messages ADD COLUMN reply_to_username TEXT');
  }
  if (!colNames.has('reply_to_text')) {
    sqliteDb.exec('ALTER TABLE messages ADD COLUMN reply_to_text TEXT');
  }

  const stmtGetUser = sqliteDb.prepare(
    'SELECT username, secret_token, created_at FROM users WHERE username = ?'
  );
  const stmtInsertUser = sqliteDb.prepare(
    'INSERT INTO users (username, secret_token, created_at) VALUES (?, ?, ?)'
  );
  const stmtInsertMsg = sqliteDb.prepare(
    'INSERT INTO messages (username, text, timestamp, reply_to_id, reply_to_username, reply_to_text) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const stmtGetRecentMsgs = sqliteDb.prepare(
    'SELECT id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text FROM messages ORDER BY id DESC LIMIT ?'
  );
  const stmtCheckRx = sqliteDb.prepare(
    'SELECT 1 FROM reactions WHERE message_id = ? AND username = ? AND emoji = ?'
  );
  const stmtAddRx = sqliteDb.prepare(
    'INSERT OR IGNORE INTO reactions (message_id, username, emoji) VALUES (?, ?, ?)'
  );
  const stmtDelRx = sqliteDb.prepare(
    'DELETE FROM reactions WHERE message_id = ? AND username = ? AND emoji = ?'
  );
  const stmtGetMsgRx = sqliteDb.prepare(
    'SELECT username, emoji FROM reactions WHERE message_id = ?'
  );

  return {
    type: 'sqlite',
    async getUser(username) {
      return { data: stmtGetUser.get(username) || null, error: null };
    },
    async insertUser(username, secretToken, createdAt) {
      try {
        stmtInsertUser.run(username, secretToken, createdAt);
        return { conflict: false, error: null };
      } catch (err) {
        if (String(err.message).includes('UNIQUE constraint')) {
          return { conflict: true, error: null };
        }
        return { conflict: false, error: err };
      }
    },
    async insertMessage(username, text, timestamp, cleanReply) {
      const result = stmtInsertMsg.run(
        username,
        text,
        timestamp,
        cleanReply ? cleanReply.id : null,
        cleanReply ? cleanReply.username : null,
        cleanReply ? cleanReply.text : null
      );
      return {
        data: {
          id: Number(result.lastInsertRowid),
          username,
          text,
          timestamp,
          replyTo: cleanReply,
          reactions: {}
        },
        error: null
      };
    },
    async toggleReaction(mid, username, emoji) {
      const exists = stmtCheckRx.get(mid, username, emoji);
      let reacted;
      if (exists) {
        stmtDelRx.run(mid, username, emoji);
        reacted = false;
      } else {
        stmtAddRx.run(mid, username, emoji);
        reacted = true;
      }
      const rows = stmtGetMsgRx.all(mid);
      return { reacted, reactions: groupReactions(rows), error: null };
    },
    async getRecentMessages(fetchLimit) {
      const rows = stmtGetRecentMsgs.all(fetchLimit).reverse();
      const ids = rows.map((r) => Number(r.id));
      let rxByMsg = new Map();
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',');
        const rxRows = sqliteDb
          .prepare(
            `SELECT message_id, username, emoji FROM reactions WHERE message_id IN (${placeholders})`
          )
          .all(...ids);
        rxByMsg = buildReactionMapFromRows(rxRows);
      }
      return {
        data: rows.map((r) => formatMessageRow(r, rxByMsg.get(Number(r.id)))),
        error: null
      };
    },
    close() {
      sqliteDb.close();
    }
  };
}

module.exports = { createSqliteAdapter };
