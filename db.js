require('dotenv').config();
const { logger: defaultLogger } = require('./src/logger');
const { generateSecretToken, normalizeReplyTo, createBoundedMap } = require('./src/db/normalize');
const { createSqliteAdapter } = require('./src/db/sqlite-adapter');
const { createSupabaseAdapter } = require('./src/db/supabase-adapter');

const MAX_USER_CACHE = 5000;
const MAX_CACHED_MESSAGES = 100;
const ALREADY_CLAIMED_ERROR =
  'This username is already claimed! If this is your username, please provide your private key to continue.';

function createDbClient(options = {}) {
  const logger = options.logger || defaultLogger;
  const disableCache = Boolean(options.disableCache || process.env.VERCEL);
  const supabaseUrl =
    options.supabaseUrl !== undefined ? options.supabaseUrl : process.env.SUPABASE_URL;
  const supabaseKey =
    options.supabaseKey !== undefined
      ? options.supabaseKey
      : process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;

  const adapter =
    options.adapter ||
    (supabaseUrl && supabaseKey
      ? createSupabaseAdapter({ url: supabaseUrl, key: supabaseKey, logger })
      : createSqliteAdapter({ dbPath: options.dbPath }));

  const userCache = createBoundedMap(MAX_USER_CACHE);
  let recentMessagesCache = null;

  async function claimOrAuthenticateUser(username, providedSecret = null) {
    if (typeof username !== 'string') {
      return { success: false, error: 'Username must be a valid text string.' };
    }

    const trimmed = username.trim();
    if (trimmed.length < 1 || trimmed.length > 20) {
      return { success: false, error: 'Username must be between 1 and 20 characters long.' };
    }

    if (userCache.has(trimmed)) {
      const cachedToken = userCache.get(trimmed);
      if (providedSecret && providedSecret.trim() === cachedToken) {
        return { success: true, isNew: false, username: trimmed, token: cachedToken };
      }
      return { success: false, error: ALREADY_CLAIMED_ERROR };
    }

    const { data: existing, error: fetchErr } = await adapter.getUser(trimmed);
    if (fetchErr) {
      return { success: false, error: 'Database error occurred. Please try again.' };
    }

    if (!existing) {
      const secretToken = generateSecretToken();
      const { conflict, error: insertErr } = await adapter.insertUser(
        trimmed,
        secretToken,
        Date.now()
      );
      if (conflict) {
        return { success: false, error: ALREADY_CLAIMED_ERROR };
      }
      if (insertErr) {
        logger.error('db_insert_user_failed', { error: insertErr });
        return { success: false, error: 'Database error occurred. Please try again.' };
      }
      userCache.set(trimmed, secretToken);
      return { success: true, isNew: true, username: trimmed, token: secretToken };
    }

    userCache.set(trimmed, existing.secret_token);
    if (providedSecret && providedSecret.trim() === existing.secret_token) {
      return { success: true, isNew: false, username: trimmed, token: existing.secret_token };
    }

    return { success: false, error: ALREADY_CLAIMED_ERROR };
  }

  async function saveMessage(username, text, replyTo = null) {
    if (!username || typeof text !== 'string') return null;
    const cleanText = text.trim();
    if (!cleanText || cleanText.length > 1000) return null;

    const cleanReply = normalizeReplyTo(replyTo);
    const { data: saved, error } = await adapter.insertMessage(
      username,
      cleanText,
      Date.now(),
      cleanReply
    );
    if (error || !saved) return null;

    if (recentMessagesCache !== null) {
      recentMessagesCache.push(saved);
      if (recentMessagesCache.length > MAX_CACHED_MESSAGES) {
        recentMessagesCache.shift();
      }
    }

    return saved;
  }

  async function toggleReaction(messageId, username, emoji) {
    const mid = Number(messageId);
    if (!Number.isInteger(mid) || mid <= 0 || !username || typeof emoji !== 'string') {
      return null;
    }
    const cleanEmoji = emoji.trim();
    if (!cleanEmoji || cleanEmoji.length > 16) return null;

    const { reacted, reactions, error } = await adapter.toggleReaction(mid, username, cleanEmoji);
    if (error) return null;

    if (recentMessagesCache !== null) {
      const cachedMsg = recentMessagesCache.find((m) => m.id === mid);
      if (cachedMsg) {
        cachedMsg.reactions = reactions;
      }
    }

    return { messageId: mid, emoji: cleanEmoji, username, reacted, reactions };
  }

  async function getRecentMessages(limit = 100) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 1000));

    if (!disableCache && safeLimit <= MAX_CACHED_MESSAGES && recentMessagesCache !== null) {
      return recentMessagesCache.slice(-safeLimit);
    }

    const fetchLimit =
      !disableCache && safeLimit <= MAX_CACHED_MESSAGES ? MAX_CACHED_MESSAGES : safeLimit;

    const { data: messages, error } = await adapter.getRecentMessages(fetchLimit);
    if (error) return [];

    if (!disableCache && safeLimit <= MAX_CACHED_MESSAGES) {
      recentMessagesCache = messages;
      return recentMessagesCache.slice(-safeLimit);
    }

    return messages;
  }

  return {
    adapterType: adapter.type,
    claimOrAuthenticateUser,
    saveMessage,
    toggleReaction,
    getRecentMessages,
    close: () => adapter.close()
  };
}

let defaultInstance = null;

function getDefaultDb() {
  if (!defaultInstance) {
    defaultInstance = createDbClient();
  }
  return defaultInstance;
}

module.exports = {
  createDbClient,
  claimOrAuthenticateUser: (...args) => getDefaultDb().claimOrAuthenticateUser(...args),
  saveMessage: (...args) => getDefaultDb().saveMessage(...args),
  toggleReaction: (...args) => getDefaultDb().toggleReaction(...args),
  getRecentMessages: (...args) => getDefaultDb().getRecentMessages(...args)
};
