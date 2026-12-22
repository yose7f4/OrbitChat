const path = require('node:path');
const { hashToken } = require('../security');
const { buildReactionMapFromRows, groupReactions, formatMessageRow } = require('./normalize');
const { createSqliteRoomOps } = require('./sqlite-rooms');

function createSqliteAdapter(options = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = options.dbPath || path.join(__dirname, '..', '..', 'chat.db');
  const sqliteDb = new DatabaseSync(dbPath);

  sqliteDb.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      secret_token TEXT,
      secret_token_hash TEXT,
      is_verified INTEGER NOT NULL DEFAULT 0,
      verified_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      text TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      reply_to_id INTEGER,
      reply_to_username TEXT,
      reply_to_text TEXT,
      deleted_at INTEGER,
      counts_for_verification INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS reactions (
      message_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      emoji TEXT NOT NULL,
      PRIMARY KEY (message_id, username, emoji)
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      owner_username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      name TEXT NOT NULL,
      max_capacity INTEGER NOT NULL DEFAULT 5 CHECK (max_capacity >= 2 AND max_capacity <= 20),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_members (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'kicked', 'left')),
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (room_id, username)
    );

    CREATE TABLE IF NOT EXISTS room_invitations (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      created_by TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS room_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      text TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      reply_to_id INTEGER,
      reply_to_username TEXT,
      reply_to_text TEXT,
      deleted_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS room_reactions (
      message_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      PRIMARY KEY (message_id, username, emoji)
    );

    CREATE INDEX IF NOT EXISTS idx_reactions_message_id ON reactions(message_id);
    CREATE INDEX IF NOT EXISTS idx_reactions_username ON reactions(username);
    CREATE INDEX IF NOT EXISTS idx_rooms_owner ON rooms(owner_username, status);
    CREATE INDEX IF NOT EXISTS idx_room_members_user_status ON room_members(username, status);
    CREATE INDEX IF NOT EXISTS idx_room_members_room_status ON room_members(room_id, status);
    CREATE INDEX IF NOT EXISTS idx_room_invitations_room ON room_invitations(room_id);
    CREATE INDEX IF NOT EXISTS idx_room_messages_room_id ON room_messages(room_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_room_reactions_message_id ON room_reactions(message_id);
  `);

  // Safe idempotent column migrations for existing local SQLite databases
  const ensureColumn = (table, col, ddl) => {
    const cols = new Set(
      sqliteDb
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name)
    );
    if (!cols.has(col)) sqliteDb.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  ensureColumn('users', 'secret_token_hash', 'secret_token_hash TEXT');
  ensureColumn('users', 'is_verified', 'is_verified INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'verified_at', 'verified_at INTEGER');
  ensureColumn('messages', 'reply_to_id', 'reply_to_id INTEGER');
  ensureColumn('messages', 'reply_to_username', 'reply_to_username TEXT');
  ensureColumn('messages', 'reply_to_text', 'reply_to_text TEXT');
  ensureColumn('messages', 'deleted_at', 'deleted_at INTEGER');
  ensureColumn(
    'messages',
    'counts_for_verification',
    'counts_for_verification INTEGER NOT NULL DEFAULT 1'
  );
  sqliteDb.exec(
    'CREATE INDEX IF NOT EXISTS idx_messages_username_ts ON messages(username, timestamp DESC)'
  );

  // Check whether legacy users.secret_token has a NOT NULL constraint (SQLite requires table rebuild)
  const userCols = sqliteDb.prepare('PRAGMA table_info(users)').all();
  const secretTokenCol = userCols.find((c) => c.name === 'secret_token');
  const needsUserRebuild = Boolean(secretTokenCol && secretTokenCol.notnull);

  if (needsUserRebuild) {
    const legacyUsers = sqliteDb.prepare('SELECT * FROM users').all();
    sqliteDb.exec('PRAGMA foreign_keys = OFF');
    sqliteDb.exec('BEGIN IMMEDIATE');
    try {
      sqliteDb.exec(`
        CREATE TABLE users_new (
          username TEXT PRIMARY KEY,
          secret_token TEXT,
          secret_token_hash TEXT,
          is_verified INTEGER NOT NULL DEFAULT 0,
          verified_at INTEGER,
          created_at INTEGER NOT NULL
        );
      `);
      const stmtCopy = sqliteDb.prepare(
        `INSERT INTO users_new (username, secret_token, secret_token_hash, is_verified, verified_at, created_at)
         VALUES (?, NULL, ?, ?, ?, ?)`
      );
      for (const row of legacyUsers) {
        const digest =
          row.secret_token_hash || (row.secret_token ? hashToken(row.secret_token) : null);
        stmtCopy.run(
          row.username,
          digest,
          row.is_verified ? 1 : 0,
          row.verified_at || null,
          row.created_at
        );
      }
      sqliteDb.exec('DROP TABLE users; ALTER TABLE users_new RENAME TO users;');
      sqliteDb.exec('COMMIT');
    } catch (err) {
      sqliteDb.exec('ROLLBACK');
      throw err;
    } finally {
      sqliteDb.exec('PRAGMA foreign_keys = ON');
    }
  } else {
    // Migrate any remaining plaintext tokens to SHA-256 hashes immediately on startup
    const legacyUsers = sqliteDb
      .prepare('SELECT username, secret_token FROM users WHERE secret_token IS NOT NULL')
      .all();
    if (legacyUsers.length > 0) {
      const stmtUpgrade = sqliteDb.prepare(
        'UPDATE users SET secret_token_hash = COALESCE(secret_token_hash, ?), secret_token = NULL WHERE username = ?'
      );
      sqliteDb.exec('BEGIN IMMEDIATE');
      try {
        for (const row of legacyUsers) {
          stmtUpgrade.run(hashToken(row.secret_token), row.username);
        }
        sqliteDb.exec('COMMIT');
      } catch (err) {
        sqliteDb.exec('ROLLBACK');
        throw err;
      }
    }
  }

  const stmtGetUser = sqliteDb.prepare(
    'SELECT username, secret_token, secret_token_hash, is_verified, verified_at, created_at FROM users WHERE username = ?'
  );
  const stmtInsertUser = sqliteDb.prepare(
    'INSERT INTO users (username, secret_token, secret_token_hash, is_verified, verified_at, created_at) VALUES (?, NULL, ?, 0, NULL, ?)'
  );
  const stmtMigrateToken = sqliteDb.prepare(
    'UPDATE users SET secret_token_hash = ?, secret_token = NULL WHERE username = ?'
  );
  const stmtLastUserMsg = sqliteDb.prepare(
    'SELECT timestamp, text FROM messages WHERE username = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1'
  );
  const stmtInsertMsg = sqliteDb.prepare(
    `INSERT INTO messages (username, text, timestamp, reply_to_id, reply_to_username, reply_to_text, counts_for_verification)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const stmtGetMsgById = sqliteDb.prepare(
    'SELECT id, username, deleted_at FROM messages WHERE id = ?'
  );
  const stmtSoftDeleteMsg = sqliteDb.prepare(
    'UPDATE messages SET deleted_at = ? WHERE id = ? AND username = ? AND deleted_at IS NULL'
  );
  const stmtGetRecentMsgs = sqliteDb.prepare(
    `SELECT id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text
     FROM messages WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ?`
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
  const stmtCountValidMsgs = sqliteDb.prepare(
    'SELECT COUNT(*) AS cnt FROM messages WHERE username = ? AND deleted_at IS NULL AND counts_for_verification = 1'
  );
  const stmtCountValidRx = sqliteDb.prepare(
    `SELECT COUNT(*) AS cnt FROM (
       SELECT DISTINCT r.message_id, r.username
       FROM reactions r
       INNER JOIN messages m ON m.id = r.message_id
       INNER JOIN users u ON u.username = r.username
       WHERE m.username = ?
         AND m.deleted_at IS NULL
         AND r.username <> m.username
     )`
  );
  const stmtSetVerified = sqliteDb.prepare(
    'UPDATE users SET is_verified = ?, verified_at = ? WHERE username = ?'
  );

  const roomOps = createSqliteRoomOps(sqliteDb);

  return {
    type: 'sqlite',
    async getUser(username) {
      const row = stmtGetUser.get(username);
      if (!row) return { data: null, error: null };
      return {
        data: {
          username: row.username,
          secret_token: row.secret_token,
          secret_token_hash: row.secret_token_hash,
          is_verified: Boolean(row.is_verified),
          verified_at: row.verified_at ? Number(row.verified_at) : null,
          created_at: Number(row.created_at)
        },
        error: null
      };
    },
    async insertUser(username, tokenHash, createdAt) {
      try {
        stmtInsertUser.run(username, tokenHash, createdAt);
        return { conflict: false, error: null };
      } catch (err) {
        if (String(err.message).includes('UNIQUE constraint')) {
          return { conflict: true, error: null };
        }
        return { conflict: false, error: err };
      }
    },
    async migrateUserTokenHash(username, tokenHash) {
      stmtMigrateToken.run(tokenHash, username);
      return { error: null };
    },
    async getLastUserMessage(username) {
      return { data: stmtLastUserMsg.get(username) || null, error: null };
    },
    async insertMessage(username, text, timestamp, cleanReply, countsForVerification = true) {
      const result = stmtInsertMsg.run(
        username,
        text,
        timestamp,
        cleanReply ? cleanReply.id : null,
        cleanReply ? cleanReply.username : null,
        cleanReply ? cleanReply.text : null,
        countsForVerification ? 1 : 0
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
    async getMessageAuthor(messageId) {
      const row = stmtGetMsgById.get(messageId);
      if (!row || row.deleted_at !== null) return { data: null, error: null };
      return { data: { id: Number(row.id), username: row.username }, error: null };
    },
    async softDeleteMessage(messageId, username, deletedAt) {
      const res = stmtSoftDeleteMsg.run(deletedAt, messageId, username);
      return { deleted: Number(res.changes) > 0, error: null };
    },
    async toggleReaction(mid, username, emoji) {
      const msg = stmtGetMsgById.get(mid);
      if (!msg || msg.deleted_at !== null) {
        return { found: false, reacted: false, reactions: {}, messageOwner: null, error: null };
      }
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
      return {
        found: true,
        reacted,
        reactions: groupReactions(rows),
        messageOwner: msg.username,
        error: null
      };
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
    async recalcVerification(username, minMessages, minReactions, now) {
      const user = stmtGetUser.get(username);
      if (!user) return { isVerified: false, changed: false, error: null };
      const msgCnt = Number(stmtCountValidMsgs.get(username).cnt);
      const rxCnt = Number(stmtCountValidRx.get(username).cnt);
      const shouldVerify = msgCnt >= minMessages && rxCnt >= minReactions;
      const current = Boolean(user.is_verified);
      if (shouldVerify !== current) {
        stmtSetVerified.run(shouldVerify ? 1 : 0, shouldVerify ? now : null, username);
        return { isVerified: shouldVerify, changed: true, error: null };
      }
      return { isVerified: current, changed: false, error: null };
    },
    ...roomOps,
    close() {
      sqliteDb.close();
    }
  };
}

module.exports = { createSqliteAdapter };
