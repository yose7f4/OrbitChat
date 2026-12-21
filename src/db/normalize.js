const crypto = require('node:crypto');

function generateSecretToken() {
  return `key_${crypto.randomBytes(16).toString('hex')}`;
}

function normalizeReplyTo(replyTo) {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const replyUser =
    typeof replyTo.username === 'string' ? replyTo.username.trim().slice(0, 20) : '';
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
  for (const row of rows) {
    const mid = Number(row.message_id);
    if (!byMsg.has(mid)) byMsg.set(mid, {});
    const reactions = byMsg.get(mid);
    if (!reactions[row.emoji]) reactions[row.emoji] = [];
    reactions[row.emoji].push(row.username);
  }
  return byMsg;
}

function groupReactions(rows) {
  const reactions = {};
  for (const row of rows) {
    if (!reactions[row.emoji]) reactions[row.emoji] = [];
    reactions[row.emoji].push(row.username);
  }
  return reactions;
}

function formatMessageRow(row, reactionsObj) {
  const replyTo =
    row.reply_to_id || row.reply_to_username || row.reply_to_text
      ? {
          id: row.reply_to_id ? Number(row.reply_to_id) : null,
          username: row.reply_to_username || 'unknown',
          text: row.reply_to_text || ''
        }
      : null;
  return {
    id: Number(row.id),
    username: row.username,
    text: row.text,
    timestamp: Number(row.timestamp),
    replyTo,
    reactions: reactionsObj || {}
  };
}

function createBoundedMap(maxSize) {
  const map = new Map();
  return {
    has: (key) => map.has(key),
    get: (key) => map.get(key),
    set: (key, value) => {
      if (map.size >= maxSize && !map.has(key)) {
        const oldestKey = map.keys().next().value;
        map.delete(oldestKey);
      }
      map.set(key, value);
    },
    size: () => map.size
  };
}

module.exports = {
  generateSecretToken,
  normalizeReplyTo,
  buildReactionMapFromRows,
  groupReactions,
  formatMessageRow,
  createBoundedMap
};
