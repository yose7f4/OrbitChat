require('dotenv').config();
const crypto = require('node:crypto');
const path = require('node:path');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;

let supabase = null;
let sqliteDb = null;
let stmtGetUser, stmtInsertUser, stmtInsertMsg, stmtGetRecentMsgs;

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
      timestamp INTEGER NOT NULL
    );
  `);

  // Prepared statements
  stmtGetUser = sqliteDb.prepare('SELECT username, secret_token, created_at FROM users WHERE username = ?');
  stmtInsertUser = sqliteDb.prepare('INSERT INTO users (username, secret_token, created_at) VALUES (?, ?, ?)');
  stmtInsertMsg = sqliteDb.prepare('INSERT INTO messages (username, text, timestamp) VALUES (?, ?, ?)');
  stmtGetRecentMsgs = sqliteDb.prepare('SELECT id, username, text, timestamp FROM messages ORDER BY id DESC LIMIT ?');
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

/**
 * Saves a message to the database.
 */
async function saveMessage(username, text) {
  if (!username || typeof text !== 'string') return null;
  const cleanText = text.trim();
  if (!cleanText || cleanText.length > 1000) return null;

  const now = Date.now();
  let saved = null;

  if (supabase) {
    const { data, error } = await supabase
      .from('orbit_messages')
      .insert({ username, text: cleanText, timestamp: now })
      .select('id, username, text, timestamp')
      .single();

    if (error) {
      console.error('Supabase saveMessage error:', error);
      return null;
    }

    saved = {
      id: Number(data.id),
      username: data.username,
      text: data.text,
      timestamp: Number(data.timestamp)
    };
  } else {
    const result = stmtInsertMsg.run(username, cleanText, now);
    saved = {
      id: Number(result.lastInsertRowid),
      username,
      text: cleanText,
      timestamp: now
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
 * Gets the most recent messages (chronological order).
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
      .select('id, username, text, timestamp')
      .order('id', { ascending: false })
      .limit(fetchLimit);

    if (error) {
      console.error('Supabase getRecentMessages error:', error);
      return [];
    }

    messages = (data || []).reverse().map(r => ({
      id: Number(r.id),
      username: r.username,
      text: r.text,
      timestamp: Number(r.timestamp)
    }));
  } else {
    const rows = stmtGetRecentMsgs.all(fetchLimit);
    messages = rows.reverse().map(r => ({
      id: r.id,
      username: r.username,
      text: r.text,
      timestamp: r.timestamp
    }));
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
  getRecentMessages
};
