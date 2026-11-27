require('dotenv').config();
const crypto = require('node:crypto');
const path = require('node:path');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;

let supabase = null;
let sqliteDb = null;
let stmtGetUser, stmtInsertUser, stmtInsertMsg, stmtGetRecentMsgs;
let stmtCheckRx, stmtAddRx, stmtDelRx, stmtGetMsgRx;

const MAX_USER_CACHE = 5000;
const MAX_CACHED_MESSAGES = 100;
const userCache = new Map();
let recentMessagesCache = null;

function cacheUser(username, token) {
  if (userCache.size >= MAX_USER_CACHE) {
    const oldestKey = userCache.keys().next().value;
    userCache.delete(oldestKey);
  }
  userCache.set(username, token);
}

if (supabaseUrl && supabaseKey) {
  const { createClient } = require('@supabase/supabase-js');
  supabase = createClient(supabaseUrl, supabaseKey);
} else {
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = process.env.VERCEL
    ? path.join('/tmp', 'chat.db')
    : path.join(__dirname, 'chat.db');
  sqliteDb = new DatabaseSync(dbPath);

  // Performance pragmas & schema initialization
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
  const colNames = new Set(msgCols.map(c => c.name));
  if (!colNames.has('reply_to_id')) {
    sqliteDb.exec('ALTER TABLE messages ADD COLUMN reply_to_id INTEGER');
  }
  if (!colNames.has('reply_to_username')) {
    sqliteDb.exec('ALTER TABLE messages ADD COLUMN reply_to_username TEXT');
  }
  if (!colNames.has('reply_to_text')) {
    sqliteDb.exec('ALTER TABLE messages ADD COLUMN reply_to_text TEXT');
  }

  // Prepared statements
  stmtGetUser = sqliteDb.prepare('SELECT username, secret_token, created_at FROM users WHERE username = ?');
  stmtInsertUser = sqliteDb.prepare('INSERT INTO users (username, secret_token, created_at) VALUES (?, ?, ?)');
  stmtInsertMsg = sqliteDb.prepare('INSERT INTO messages (username, text, timestamp, reply_to_id, reply_to_username, reply_to_text) VALUES (?, ?, ?, ?, ?, ?)');
  stmtGetRecentMsgs = sqliteDb.prepare('SELECT id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text FROM messages ORDER BY id DESC LIMIT ?');
  stmtCheckRx = sqliteDb.prepare('SELECT 1 FROM reactions WHERE message_id = ? AND username = ? AND emoji = ?');
  stmtAddRx = sqliteDb.prepare('INSERT OR IGNORE INTO reactions (message_id, username, emoji) VALUES (?, ?, ?)');
  stmtDelRx = sqliteDb.prepare('DELETE FROM reactions WHERE message_id = ? AND username = ? AND emoji = ?');
  stmtGetMsgRx = sqliteDb.prepare('SELECT username, emoji FROM reactions WHERE message_id = ?');
}

/**
 * Validates and claims or authenticates a username.
 * Rules:
 * - 1 to 20 characters.
 * - Strict exact match.
 * - Letters, numbers, symbols, spaces, emojis allowed.
 */
async function claimOrAuthenticateUser(username, providedSecret = null) {
  if (typeof username !== 'string') {
    return { success: false, error: 'Username must be a valid text string.' };
  }

  const trimmed = username.trim();
  if (trimmed.length < 1 || trimmed.length > 20) {
    return { success: false, error: 'Username must be between 1 and 20 characters long.' };
  }

  // Fast path: check in-memory immutable handle->token cache
  if (userCache.has(trimmed)) {
    const cachedToken = userCache.get(trimmed);
    if (providedSecret && providedSecret.trim() === cachedToken) {
      return {
        success: true,
        isNew: false,
        username: trimmed,
        token: cachedToken
      };
    }
    return {
      success: false,
      error: 'This username is already claimed! If this is your username, please provide your private key to continue.'
    };
  }

  if (supabase) {
    const { data: existing, error: fetchErr } = await supabase
      .from('orbit_users')
      .select('username, secret_token, created_at')
      .eq('username', trimmed)
      .maybeSingle();

    if (fetchErr) {
      console.error('Supabase fetch error:', fetchErr);
      return { success: false, error: 'Database error occurred. Please try again.' };
    }

    if (!existing) {
      const secretToken = 'key_' + crypto.randomBytes(16).toString('hex');
      const now = Date.now();
      const { error: insertErr } = await supabase
        .from('orbit_users')
        .insert({ username: trimmed, secret_token: secretToken, created_at: now });

      if (insertErr) {
        if (insertErr.code === '23505') {
          return {
            success: false,
            error: 'This username is already claimed! If this is your username, please provide your private key to continue.'
          };
        }
        console.error('Supabase insert error:', insertErr);
        return { success: false, error: 'Database error occurred. Please try again.' };
      }

      cacheUser(trimmed, secretToken);
      return {
        success: true,
        isNew: true,
        username: trimmed,
        token: secretToken
      };
    }

    cacheUser(trimmed, existing.secret_token);
    if (providedSecret && providedSecret.trim() === existing.secret_token) {
      return {
        success: true,
        isNew: false,
        username: trimmed,
        token: existing.secret_token
      };
    }

    return {
      success: false,
      error: 'This username is already claimed! If this is your username, please provide your private key to continue.'
    };
  }

  // SQLite fallback
  const existing = stmtGetUser.get(trimmed);

  if (!existing) {
    const secretToken = 'key_' + crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    stmtInsertUser.run(trimmed, secretToken, now);
    cacheUser(trimmed, secretToken);

    return {
      success: true,
      isNew: true,
      username: trimmed,
      token: secretToken
    };
  }

  cacheUser(trimmed, existing.secret_token);
  if (providedSecret && providedSecret.trim() === existing.secret_token) {
    return {
      success: true,
      isNew: false,
      username: trimmed,
      token: existing.secret_token
    };
  }

  return {
    success: false,
    error: 'This username is already claimed! If this is your username, please provide your private key to continue.'
  };
}

function normalizeReplyTo(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const replyUser = typeof replyTo.username === 'string' ? replyTo.username.trim().slice(0, 20) : '';
  const replyText = typeof replyTo.text === 'string' ? replyTo.text.trim().slice(0, 200) : '';
  const rawId = Number(replyTo.id);
  const replyId = Number.isInteger(rawId) && rawId > 0 ? rawId : null;
  if (!replyUser && !replyText && !replyId) return null;
  return {
    id: replyId,
    username: replyUser || 'unknown',
    text: replyText
  };
}

function buildReactionMapFromRows(rows) {
  const byMsg = new Map();
  for (const r of rows) {
    const mid = Number(r.message_id);
    if (!byMsg.has(mid)) byMsg.set(mid, {});
    const rx = byMsg.get(mid);
    if (!rx[r.emoji]) rx[r.emoji] = [];
    rx[r.emoji].push(r.username);
  }
  return byMsg;
}

function formatMessageRow(r, reactionsObj) {
  const replyTo = (r.reply_to_id || r.reply_to_username || r.reply_to_text)
    ? {
        id: r.reply_to_id ? Number(r.reply_to_id) : null,
        username: r.reply_to_username || 'unknown',
        text: r.reply_to_text || ''
      }
    : null;
  return {
    id: Number(r.id),
    username: r.username,
    text: r.text,
    timestamp: Number(r.timestamp),
    replyTo,
    reactions: reactionsObj || {}
  };
}

/**
 * Saves a message to the database (with optional replyTo metadata).
 */
async function saveMessage(username, text, replyTo = null) {
  if (!username || typeof text !== 'string') return null;
  const cleanText = text.trim();
  if (!cleanText || cleanText.length > 1000) return null;

  const cleanReply = normalizeReplyTo(replyTo);
  const now = Date.now();
  let saved = null;

  if (supabase) {
    const { data, error } = await supabase
      .from('orbit_messages')
      .insert({
        username,
        text: cleanText,
        timestamp: now,
        reply_to_id: cleanReply ? cleanReply.id : null,
        reply_to_username: cleanReply ? cleanReply.username : null,
        reply_to_text: cleanReply ? cleanReply.text : null
      })
      .select('id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text')
      .single();

    if (error) {
      console.error('Supabase saveMessage error:', error);
      return null;
    }

    saved = formatMessageRow(data, {});
  } else {
    const result = stmtInsertMsg.run(
      username,
      cleanText,
      now,
      cleanReply ? cleanReply.id : null,
      cleanReply ? cleanReply.username : null,
      cleanReply ? cleanReply.text : null
    );
    saved = {
      id: Number(result.lastInsertRowid),
      username,
      text: cleanText,
      timestamp: now,
      replyTo: cleanReply,
      reactions: {}
    };
  }

  if (recentMessagesCache !== null) {
    recentMessagesCache.push(saved);
    if (recentMessagesCache.length > MAX_CACHED_MESSAGES) {
      recentMessagesCache.shift();
    }
  }

  return saved;
}

/**
 * Toggles an emoji reaction for a user on a message and returns updated reactions for that message.
 */
async function toggleReaction(messageId, username, emoji) {
  const mid = Number(messageId);
  if (!Number.isInteger(mid) || mid <= 0 || !username || typeof emoji !== 'string') {
    return null;
  }
  const cleanEmoji = emoji.trim();
  if (!cleanEmoji || cleanEmoji.length > 16) return null;

  let reacted = false;
  let reactions = {};

  if (supabase) {
    const { data: existing, error: checkErr } = await supabase
      .from('orbit_reactions')
      .select('emoji')
      .eq('message_id', mid)
      .eq('username', username)
      .eq('emoji', cleanEmoji)
      .maybeSingle();

    if (checkErr) {
      console.error('Supabase reaction check error:', checkErr);
      return null;
    }

    if (existing) {
      const { error: delErr } = await supabase
        .from('orbit_reactions')
        .delete()
        .eq('message_id', mid)
        .eq('username', username)
        .eq('emoji', cleanEmoji);
      if (delErr) {
        console.error('Supabase reaction delete error:', delErr);
        return null;
      }
      reacted = false;
    } else {
      const { error: insErr } = await supabase
        .from('orbit_reactions')
        .insert({ message_id: mid, username, emoji: cleanEmoji });
      if (insErr && insErr.code !== '23505') {
        console.error('Supabase reaction insert error:', insErr);
        return null;
      }
      reacted = true;
    }

    const { data: allRows, error: listErr } = await supabase
      .from('orbit_reactions')
      .select('username, emoji')
      .eq('message_id', mid);

    if (!listErr && allRows) {
      for (const r of allRows) {
        if (!reactions[r.emoji]) reactions[r.emoji] = [];
        reactions[r.emoji].push(r.username);
      }
    }
  } else {
    const exists = stmtCheckRx.get(mid, username, cleanEmoji);
    if (exists) {
      stmtDelRx.run(mid, username, cleanEmoji);
      reacted = false;
    } else {
      stmtAddRx.run(mid, username, cleanEmoji);
      reacted = true;
    }

    const rows = stmtGetMsgRx.all(mid);
    for (const r of rows) {
      if (!reactions[r.emoji]) reactions[r.emoji] = [];
      reactions[r.emoji].push(r.username);
    }
  }

  if (recentMessagesCache !== null) {
    const cachedMsg = recentMessagesCache.find(m => m.id === mid);
    if (cachedMsg) {
      cachedMsg.reactions = reactions;
    }
  }

  return {
    messageId: mid,
    emoji: cleanEmoji,
    username,
    reacted,
    reactions
  };
}

/**
 * Gets the most recent messages (chronological order) with reactions and reply metadata.
 */
async function getRecentMessages(limit = 100) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 1000));

  if (!process.env.VERCEL && safeLimit <= MAX_CACHED_MESSAGES && recentMessagesCache !== null) {
    return recentMessagesCache.slice(-safeLimit);
  }

  const fetchLimit = !process.env.VERCEL && safeLimit <= MAX_CACHED_MESSAGES
    ? MAX_CACHED_MESSAGES
    : safeLimit;

  let messages = [];
  if (supabase) {
    const { data, error } = await supabase
      .from('orbit_messages')
      .select('id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text')
      .order('id', { ascending: false })
      .limit(fetchLimit);

    if (error) {
      console.error('Supabase getRecentMessages error:', error);
      return [];
    }

    const rawRows = (data || []).reverse();
    const ids = rawRows.map(r => Number(r.id));
    let rxByMsg = new Map();
    if (ids.length > 0) {
      const { data: rxData, error: rxErr } = await supabase
        .from('orbit_reactions')
        .select('message_id, username, emoji')
        .in('message_id', ids);
      if (!rxErr && rxData) {
        rxByMsg = buildReactionMapFromRows(rxData);
      }
    }

    messages = rawRows.map(r => formatMessageRow(r, rxByMsg.get(Number(r.id))));
  } else {
    const rows = stmtGetRecentMsgs.all(fetchLimit).reverse();
    const ids = rows.map(r => Number(r.id));
    let rxByMsg = new Map();
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(',');
      const rxRows = sqliteDb
        .prepare(`SELECT message_id, username, emoji FROM reactions WHERE message_id IN (${placeholders})`)
        .all(...ids);
      rxByMsg = buildReactionMapFromRows(rxRows);
    }

    messages = rows.map(r => formatMessageRow(r, rxByMsg.get(Number(r.id))));
  }

  if (!process.env.VERCEL && safeLimit <= MAX_CACHED_MESSAGES) {
    recentMessagesCache = messages;
    return recentMessagesCache.slice(-safeLimit);
  }

  return messages;
}

module.exports = {
  claimOrAuthenticateUser,
  saveMessage,
  toggleReaction,
  getRecentMessages
};
