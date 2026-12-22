require('dotenv').config();
const { logger: defaultLogger } = require('./src/logger');
const {
  hashToken,
  verifyStoredToken,
  generateSecretToken,
  generateInviteCode
} = require('./src/security');
const {
  ROOM_UNAVAILABLE_ERROR,
  normalizeReplyTo,
  createBoundedMap
} = require('./src/db/normalize');

const MAX_USER_CACHE = 5000;
const MAX_CACHED_MESSAGES = 100;
// Server-only verification policy (never send numerical thresholds to clients)
const VERIFICATION_MIN_MESSAGES = 20;
const VERIFICATION_MIN_REACTIONS = 10;
const DEFAULT_MIN_MESSAGE_INTERVAL_MS = 1500;
const ALREADY_CLAIMED_ERROR =
  'This username is already claimed! If this is your username, please provide your private key to continue.';

function createDbClient(options = {}) {
  const logger = options.logger || defaultLogger;
  const disableCache = Boolean(options.disableCache || process.env.VERCEL);
  const minMessageIntervalMs =
    options.minMessageIntervalMs !== undefined
      ? options.minMessageIntervalMs
      : DEFAULT_MIN_MESSAGE_INTERVAL_MS;
  const nowFn = options.nowFn || (() => Date.now());
  const supabaseUrl =
    options.supabaseUrl !== undefined ? options.supabaseUrl : process.env.SUPABASE_URL;
  const supabaseKey =
    options.supabaseKey !== undefined
      ? options.supabaseKey
      : process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;

  if (!options.adapter && !options.dbPath && process.env.VERCEL && !(supabaseUrl && supabaseKey)) {
    throw new Error(
      'Persistent database required in production: configure SUPABASE_URL and SUPABASE_KEY.'
    );
  }

  const adapter =
    options.adapter ||
    (supabaseUrl && supabaseKey
      ? require('./src/db/supabase-adapter').createSupabaseAdapter({
          url: supabaseUrl,
          key: supabaseKey,
          logger
        })
      : require('./src/db/sqlite-adapter').createSqliteAdapter({ dbPath: options.dbPath }));

  // Stores ONLY SHA-256 token hashes, never plaintext tokens
  const userHashCache = createBoundedMap(MAX_USER_CACHE);
  let recentMessagesCache = null;

  async function claimOrAuthenticateUser(username, providedSecret = null) {
    if (typeof username !== 'string') {
      return { success: false, error: 'Username must be a valid text string.' };
    }

    const trimmed = username.trim();
    if (trimmed.length < 1 || trimmed.length > 20) {
      return { success: false, error: 'Username must be between 1 and 20 characters long.' };
    }

    // Fast path checks in-memory SHA-256 hash using constant-time equality
    if (userHashCache.has(trimmed)) {
      const cachedHash = userHashCache.get(trimmed);
      const { match } = verifyStoredToken(providedSecret, cachedHash);
      if (match) {
        const userRec = await adapter.getUser(trimmed);
        return {
          success: true,
          isNew: false,
          username: trimmed,
          isVerified: Boolean(userRec.data?.is_verified)
        };
      }
      return { success: false, error: ALREADY_CLAIMED_ERROR };
    }

    const { data: existing, error: fetchErr } = await adapter.getUser(trimmed);
    if (fetchErr) {
      return { success: false, error: 'Database error occurred. Please try again.' };
    }

    if (!existing) {
      const rawToken = generateSecretToken();
      const tokenHash = hashToken(rawToken);
      const { conflict, error: insertErr } = await adapter.insertUser(trimmed, tokenHash, nowFn());
      if (conflict) {
        return { success: false, error: ALREADY_CLAIMED_ERROR };
      }
      if (insertErr) {
        logger.error('db_insert_user_failed', { error: insertErr });
        return { success: false, error: 'Database error occurred. Please try again.' };
      }
      userHashCache.set(trimmed, tokenHash);
      // Plaintext token is returned ONLY once at account creation
      return {
        success: true,
        isNew: true,
        username: trimmed,
        token: rawToken,
        isVerified: false
      };
    }

    const check = verifyStoredToken(
      providedSecret,
      existing.secret_token_hash,
      existing.secret_token
    );

    if (existing.secret_token_hash) {
      userHashCache.set(trimmed, existing.secret_token_hash);
    }

    if (check.match) {
      if (check.needsMigration && adapter.migrateUserTokenHash) {
        const upgradedHash = hashToken(providedSecret.trim());
        await adapter.migrateUserTokenHash(trimmed, upgradedHash);
        userHashCache.set(trimmed, upgradedHash);
      }
      return {
        success: true,
        isNew: false,
        username: trimmed,
        isVerified: Boolean(existing.is_verified)
      };
    }

    return { success: false, error: ALREADY_CLAIMED_ERROR };
  }

  async function recalcUserVerification(username) {
    if (!username || !adapter.recalcVerification) {
      return { isVerified: false, changed: false };
    }
    const res = await adapter.recalcVerification(
      username,
      VERIFICATION_MIN_MESSAGES,
      VERIFICATION_MIN_REACTIONS,
      nowFn()
    );
    return { isVerified: Boolean(res.isVerified), changed: Boolean(res.changed) };
  }

  async function isUserVerified(username) {
    const res = await recalcUserVerification(username);
    return res.isVerified;
  }

  async function saveMessage(username, text, replyTo = null) {
    if (!username || typeof text !== 'string') return null;
    const cleanText = text.trim();
    if (!cleanText || cleanText.length > 1000) return null;

    const now = nowFn();
    let countsForVerification = true;
    if (adapter.getLastUserMessage && minMessageIntervalMs > 0) {
      const { data: last } = await adapter.getLastUserMessage(username);
      if (last) {
        const elapsed = now - Number(last.timestamp);
        if (elapsed < minMessageIntervalMs) countsForVerification = false;
        if (
          String(last.text || '')
            .trim()
            .toLowerCase() === cleanText.toLowerCase()
        ) {
          countsForVerification = false;
        }
      }
    }

    const cleanReply = normalizeReplyTo(replyTo);
    const { data: saved, error } = await adapter.insertMessage(
      username,
      cleanText,
      now,
      cleanReply,
      countsForVerification
    );
    if (error || !saved) return null;

    if (recentMessagesCache !== null) {
      recentMessagesCache.push(saved);
      if (recentMessagesCache.length > MAX_CACHED_MESSAGES) {
        recentMessagesCache.shift();
      }
    }

    if (countsForVerification) {
      await recalcUserVerification(username);
    }

    return saved;
  }

  async function deleteMessage(messageId, username) {
    const mid = Number(messageId);
    if (!Number.isInteger(mid) || mid <= 0 || !username || !adapter.softDeleteMessage) {
      return { deleted: false, isVerified: false };
    }
    const { deleted } = await adapter.softDeleteMessage(mid, username, nowFn());
    if (deleted && recentMessagesCache !== null) {
      recentMessagesCache = recentMessagesCache.filter((m) => m.id !== mid);
    }
    const ver = deleted ? await recalcUserVerification(username) : { isVerified: false };
    return { deleted, isVerified: ver.isVerified };
  }

  async function toggleReaction(messageId, username, emoji) {
    const mid = Number(messageId);
    if (!Number.isInteger(mid) || mid <= 0 || !username || typeof emoji !== 'string') {
      return null;
    }
    const cleanEmoji = emoji.trim();
    if (!cleanEmoji || cleanEmoji.length > 16) return null;

    const { found, reacted, reactions, messageOwner, error } = await adapter.toggleReaction(
      mid,
      username,
      cleanEmoji
    );
    if (error || found === false) return null;

    if (recentMessagesCache !== null) {
      const cachedMsg = recentMessagesCache.find((m) => m.id === mid);
      if (cachedMsg) cachedMsg.reactions = reactions;
    }

    let ownerVerification = null;
    if (messageOwner && messageOwner !== username) {
      ownerVerification = await recalcUserVerification(messageOwner);
    }

    return {
      messageId: mid,
      emoji: cleanEmoji,
      username,
      reacted,
      reactions,
      messageOwner,
      ownerVerified: ownerVerification ? ownerVerification.isVerified : null,
      ownerVerificationChanged: ownerVerification ? ownerVerification.changed : false
    };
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

  // Private room operations (every permission verified strictly against DB)
  async function createRoom(ownerUsername, { name, maxCapacity = 5, generateInvite = false }) {
    const verified = await isUserVerified(ownerUsername);
    if (!verified) {
      return { success: false, error: ROOM_UNAVAILABLE_ERROR };
    }
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cap = Number(maxCapacity);
    if (!cleanName || cleanName.length > 40) {
      return { success: false, error: 'Room name must be between 1 and 40 characters.' };
    }
    if (!Number.isInteger(cap) || cap < 2 || cap > 20) {
      return { success: false, error: 'Capacity must be between 2 and 20.' };
    }
    const now = nowFn();
    const { data: room, error } = await adapter.createRoom({
      ownerUsername,
      name: cleanName,
      maxCapacity: cap,
      now
    });
    if (error || !room) {
      return { success: false, error: 'Could not create room.' };
    }
    let invite = null;
    if (generateInvite) {
      const invRes = await createRoomInvite(room.id, ownerUsername, { expiresInHours: 168 });
      if (invRes.success) invite = invRes.invite;
    }
    return { success: true, room, invite };
  }

  async function listUserRooms(username) {
    const { data, error } = await adapter.listUserRooms(username);
    if (error) return [];
    return data;
  }

  async function getRoomAccess(roomId, username) {
    const [{ data: room }, { data: membership }] = await Promise.all([
      adapter.getRoomById(roomId),
      adapter.getRoomMembership(roomId, username)
    ]);
    if (!room) return { allowed: false, room: null, membership: null, error: 'Room not found.' };
    if (!membership || membership.status !== 'active') {
      return {
        allowed: false,
        room: null,
        membership: null,
        error: 'You do not have access to this room.'
      };
    }
    return { allowed: true, room: { ...room, role: membership.role }, membership };
  }

  async function openRoom(roomId, username, msgLimit = 100) {
    const access = await getRoomAccess(roomId, username);
    if (!access.allowed) return { success: false, error: access.error };
    const [{ data: members }, { data: messages }] = await Promise.all([
      adapter.listRoomMembers(roomId),
      adapter.getRoomMessages(roomId, Math.max(1, Math.min(msgLimit, 200)))
    ]);
    let invites = [];
    if (access.membership.role === 'owner') {
      const invRes = await adapter.listInvites({ roomId, now: nowFn() });
      invites = invRes.data || [];
    }
    return {
      success: true,
      room: access.room,
      members: members || [],
      messages: messages || [],
      invites
    };
  }

  async function updateRoom(roomId, actorUsername, updates) {
    const access = await getRoomAccess(roomId, actorUsername);
    if (!access.allowed) return { success: false, error: access.error };
    if (access.membership.role !== 'owner') {
      return { success: false, error: 'Only the room owner can modify room settings.' };
    }
    const { data: room, error } = await adapter.updateRoom({
      roomId,
      name: updates.name,
      maxCapacity: updates.maxCapacity,
      now: nowFn()
    });
    if (error || !room) {
      return { success: false, error: error || 'Could not update room.' };
    }
    return { success: true, room };
  }

  async function deleteRoom(roomId, actorUsername) {
    const access = await getRoomAccess(roomId, actorUsername);
    if (!access.allowed) return { success: false, error: access.error };
    if (access.membership.role !== 'owner') {
      return { success: false, error: 'Only the room owner can delete this room.' };
    }
    const { error } = await adapter.deleteRoom({ roomId, now: nowFn() });
    if (error) return { success: false, error: 'Could not delete room.' };
    return { success: true };
  }

  async function createRoomInvite(
    roomId,
    actorUsername,
    { expiresInHours = 168, revokeExisting = false } = {}
  ) {
    const access = await getRoomAccess(roomId, actorUsername);
    if (!access.allowed) return { success: false, error: access.error };
    if (access.membership.role !== 'owner') {
      return { success: false, error: 'Only the room owner can manage invitations.' };
    }
    const rawCode = generateInviteCode();
    const tokenHash = hashToken(rawCode);
    const now = nowFn();
    const expiresAt = now + Math.max(1, Math.min(Number(expiresInHours) || 168, 720)) * 3600_000;
    const { data, error } = await adapter.createInvite({
      roomId,
      tokenHash,
      createdBy: actorUsername,
      now,
      expiresAt,
      revokeExisting: Boolean(revokeExisting)
    });
    if (error || !data) return { success: false, error: 'Could not generate invitation.' };
    // Raw invite code is returned ONCE; only its SHA-256 hash lives in the database
    return { success: true, invite: { ...data, code: rawCode } };
  }

  async function listRoomInvites(roomId, actorUsername) {
    const access = await getRoomAccess(roomId, actorUsername);
    if (!access.allowed) return { success: false, error: access.error };
    if (access.membership.role !== 'owner') {
      return { success: false, error: 'Only the room owner can view invitations.' };
    }
    const { data } = await adapter.listInvites({ roomId, now: nowFn() });
    return { success: true, invites: data || [] };
  }

  async function revokeRoomInvite(roomId, actorUsername, inviteId = null) {
    const access = await getRoomAccess(roomId, actorUsername);
    if (!access.allowed) return { success: false, error: access.error };
    if (access.membership.role !== 'owner') {
      return { success: false, error: 'Only the room owner can revoke invitations.' };
    }
    const { revokedCount, error } = await adapter.revokeInvite({ roomId, inviteId, now: nowFn() });
    if (error) return { success: false, error: 'Could not revoke invitation.' };
    return { success: true, revokedCount };
  }

  async function joinRoomByInvite(rawCode, username) {
    if (typeof rawCode !== 'string' || rawCode.trim().length < 8) {
      return { success: false, error: 'Invalid invitation code.' };
    }
    const tokenHash = hashToken(rawCode.trim());
    const result = await adapter.joinRoomByInvite({ tokenHash, username, now: nowFn() });
    return result;
  }

  async function kickRoomMember(roomId, actorUsername, targetUsername) {
    const access = await getRoomAccess(roomId, actorUsername);
    if (!access.allowed) return { success: false, error: access.error };
    if (access.membership.role !== 'owner') {
      return { success: false, error: 'Only the room owner can kick members.' };
    }
    if (targetUsername === actorUsername) {
      return { success: false, error: 'You cannot kick yourself. Delete the room instead.' };
    }
    const { data: targetMember } = await adapter.getRoomMembership(roomId, targetUsername);
    if (!targetMember || targetMember.status !== 'active') {
      return { success: false, error: 'Member not found in this room.' };
    }
    await adapter.setMemberStatus({ roomId, username: targetUsername, status: 'kicked' });
    const { data: members } = await adapter.listRoomMembers(roomId);
    return {
      success: true,
      kickedUsername: targetUsername,
      members: members || [],
      memberCount: (members || []).length
    };
  }

  async function leaveRoom(roomId, username) {
    const access = await getRoomAccess(roomId, username);
    if (!access.allowed) return { success: false, error: access.error };
    if (access.membership.role === 'owner') {
      return { success: false, error: 'Room owners cannot leave. Delete the room instead.' };
    }
    await adapter.setMemberStatus({ roomId, username, status: 'left' });
    const { data: members } = await adapter.listRoomMembers(roomId);
    return { success: true, members: members || [], memberCount: (members || []).length };
  }

  async function saveRoomMessage(roomId, username, text, replyTo = null) {
    const access = await getRoomAccess(roomId, username);
    if (!access.allowed) return { success: false, error: access.error };
    if (typeof text !== 'string') return { success: false, error: 'Invalid message text.' };
    const cleanText = text.trim();
    if (!cleanText || cleanText.length > 1000) {
      return { success: false, error: 'Message must be between 1 and 1000 characters.' };
    }
    const cleanReply = normalizeReplyTo(replyTo);
    const { data, error } = await adapter.insertRoomMessage({
      roomId,
      username,
      text: cleanText,
      timestamp: nowFn(),
      cleanReply
    });
    if (error || !data) return { success: false, error: 'Could not save room message.' };
    return { success: true, message: data };
  }

  async function toggleRoomReaction(roomId, messageId, username, emoji) {
    const access = await getRoomAccess(roomId, username);
    if (!access.allowed) return { success: false, error: access.error };
    const mid = Number(messageId);
    if (!Number.isInteger(mid) || mid <= 0 || typeof emoji !== 'string') {
      return { success: false, error: 'Invalid reaction.' };
    }
    const cleanEmoji = emoji.trim();
    if (!cleanEmoji || cleanEmoji.length > 16) {
      return { success: false, error: 'Invalid reaction.' };
    }
    const { found, reacted, reactions, error } = await adapter.toggleRoomReaction({
      roomId,
      messageId: mid,
      username,
      emoji: cleanEmoji
    });
    if (error || !found) return { success: false, error: 'Message not found in this room.' };
    return { success: true, roomId, messageId: mid, reacted, reactions };
  }

  return {
    adapterType: adapter.type,
    claimOrAuthenticateUser,
    saveMessage,
    deleteMessage,
    toggleReaction,
    getRecentMessages,
    isUserVerified,
    recalcUserVerification,
    createRoom,
    listUserRooms,
    getRoomAccess,
    openRoom,
    updateRoom,
    deleteRoom,
    createRoomInvite,
    listRoomInvites,
    revokeRoomInvite,
    joinRoomByInvite,
    kickRoomMember,
    leaveRoom,
    saveRoomMessage,
    toggleRoomReaction,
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
  deleteMessage: (...args) => getDefaultDb().deleteMessage(...args),
  toggleReaction: (...args) => getDefaultDb().toggleReaction(...args),
  getRecentMessages: (...args) => getDefaultDb().getRecentMessages(...args),
  isUserVerified: (...args) => getDefaultDb().isUserVerified(...args),
  createRoom: (...args) => getDefaultDb().createRoom(...args),
  listUserRooms: (...args) => getDefaultDb().listUserRooms(...args),
  openRoom: (...args) => getDefaultDb().openRoom(...args),
  updateRoom: (...args) => getDefaultDb().updateRoom(...args),
  deleteRoom: (...args) => getDefaultDb().deleteRoom(...args),
  createRoomInvite: (...args) => getDefaultDb().createRoomInvite(...args),
  listRoomInvites: (...args) => getDefaultDb().listRoomInvites(...args),
  revokeRoomInvite: (...args) => getDefaultDb().revokeRoomInvite(...args),
  joinRoomByInvite: (...args) => getDefaultDb().joinRoomByInvite(...args),
  kickRoomMember: (...args) => getDefaultDb().kickRoomMember(...args),
  leaveRoom: (...args) => getDefaultDb().leaveRoom(...args),
  saveRoomMessage: (...args) => getDefaultDb().saveRoomMessage(...args),
  toggleRoomReaction: (...args) => getDefaultDb().toggleRoomReaction(...args)
};
