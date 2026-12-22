const { generateSecretToken, generateInviteCode, hashToken } = require('../security');

// Exact generic message shown when unverified user attempts room creation (never leak thresholds!)
const ROOM_UNAVAILABLE_ERROR =
  'Room creation is currently unavailable for your account. You need to participate more in the general chat to verify and be able to create a room.';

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
  const msg = {
    id: Number(row.id),
    username: row.username,
    text: row.text,
    timestamp: Number(row.timestamp),
    replyTo,
    reactions: reactionsObj || {}
  };
  if (row.room_id) msg.roomId = row.room_id;
  return msg;
}

function formatRoomSummary(row, memberCount = 1, role = 'member') {
  return {
    id: row.id,
    name: row.name,
    ownerUsername: row.owner_username,
    maxCapacity: Number(row.max_capacity),
    memberCount: Number(memberCount),
    role,
    status: row.status,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at || row.created_at)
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
    delete: (key) => map.delete(key),
    size: () => map.size
  };
}

module.exports = {
  ROOM_UNAVAILABLE_ERROR,
  generateSecretToken,
  generateInviteCode,
  hashToken,
  normalizeReplyTo,
  buildReactionMapFromRows,
  groupReactions,
  formatMessageRow,
  formatRoomSummary,
  createBoundedMap
};
