const crypto = require('node:crypto');
const {
  buildReactionMapFromRows,
  groupReactions,
  formatMessageRow,
  formatRoomSummary
} = require('./normalize');

function createSqliteRoomOps(sqliteDb) {
  const runTx = (fn) => {
    sqliteDb.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      sqliteDb.exec('COMMIT');
      return res;
    } catch (err) {
      sqliteDb.exec('ROLLBACK');
      throw err;
    }
  };

  const stmtInsertRoom = sqliteDb.prepare(
    `INSERT INTO rooms (id, owner_username, name, max_capacity, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?)`
  );
  const stmtUpsertMember = sqliteDb.prepare(
    `INSERT INTO room_members (room_id, username, role, status, joined_at)
     VALUES (?, ?, ?, 'active', ?)
     ON CONFLICT(room_id, username) DO UPDATE SET
       role = excluded.role, status = 'active', joined_at = excluded.joined_at`
  );
  const stmtGetRoom = sqliteDb.prepare('SELECT * FROM rooms WHERE id = ?');
  const stmtGetMember = sqliteDb.prepare(
    'SELECT * FROM room_members WHERE room_id = ? AND username = ?'
  );
  const stmtCountActive = sqliteDb.prepare(
    "SELECT COUNT(*) AS cnt FROM room_members WHERE room_id = ? AND status = 'active'"
  );
  const stmtListUserRooms = sqliteDb.prepare(
    `SELECT r.*, rm.role,
       (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.id AND m.status = 'active') AS member_count
     FROM rooms r
     INNER JOIN room_members rm ON rm.room_id = r.id
     WHERE rm.username = ? AND rm.status = 'active' AND r.status = 'active'
     ORDER BY r.updated_at DESC`
  );
  const stmtListMembers = sqliteDb.prepare(
    `SELECT username, role, joined_at FROM room_members
     WHERE room_id = ? AND status = 'active'
     ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END, joined_at ASC`
  );
  const stmtUpdateRoom = sqliteDb.prepare(
    'UPDATE rooms SET name = ?, max_capacity = ?, updated_at = ? WHERE id = ?'
  );
  const stmtDeleteRoom = sqliteDb.prepare(
    "UPDATE rooms SET status = 'deleted', updated_at = ? WHERE id = ?"
  );
  const stmtRevokeRoomInvites = sqliteDb.prepare(
    'UPDATE room_invitations SET revoked_at = ? WHERE room_id = ? AND revoked_at IS NULL'
  );
  const stmtRevokeInviteById = sqliteDb.prepare(
    'UPDATE room_invitations SET revoked_at = ? WHERE id = ? AND room_id = ? AND revoked_at IS NULL'
  );
  const stmtInsertInvite = sqliteDb.prepare(
    `INSERT INTO room_invitations (id, room_id, token_hash, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const stmtGetInviteByHash = sqliteDb.prepare(
    'SELECT * FROM room_invitations WHERE token_hash = ?'
  );
  const stmtListInvites = sqliteDb.prepare(
    `SELECT id, room_id, created_by, created_at, expires_at
     FROM room_invitations
     WHERE room_id = ? AND revoked_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC`
  );
  const stmtSetMemberStatus = sqliteDb.prepare(
    'UPDATE room_members SET status = ? WHERE room_id = ? AND username = ?'
  );
  const stmtInsertRoomMsg = sqliteDb.prepare(
    `INSERT INTO room_messages (room_id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const stmtGetRoomMsgs = sqliteDb.prepare(
    `SELECT id, room_id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text
     FROM room_messages
     WHERE room_id = ? AND deleted_at IS NULL
     ORDER BY id DESC LIMIT ?`
  );
  const stmtGetRoomMsgById = sqliteDb.prepare(
    'SELECT id, room_id FROM room_messages WHERE id = ? AND deleted_at IS NULL'
  );
  const stmtCheckRx = sqliteDb.prepare(
    'SELECT 1 FROM room_reactions WHERE message_id = ? AND username = ? AND emoji = ?'
  );
  const stmtAddRx = sqliteDb.prepare(
    'INSERT OR IGNORE INTO room_reactions (message_id, username, emoji) VALUES (?, ?, ?)'
  );
  const stmtDelRx = sqliteDb.prepare(
    'DELETE FROM room_reactions WHERE message_id = ? AND username = ? AND emoji = ?'
  );
  const stmtGetRx = sqliteDb.prepare(
    'SELECT username, emoji FROM room_reactions WHERE message_id = ?'
  );

  return {
    async createRoom({ ownerUsername, name, maxCapacity, now }) {
      const id = crypto.randomUUID();
      runTx(() => {
        stmtInsertRoom.run(id, ownerUsername, name, maxCapacity, now, now);
        stmtUpsertMember.run(id, ownerUsername, 'owner', now);
      });
      const row = stmtGetRoom.get(id);
      return { data: formatRoomSummary(row, 1, 'owner'), error: null };
    },
    async listUserRooms(username) {
      const rows = stmtListUserRooms.all(username);
      return {
        data: rows.map((r) => formatRoomSummary(r, r.member_count, r.role)),
        error: null
      };
    },
    async getRoomById(roomId) {
      const row = stmtGetRoom.get(roomId);
      if (!row || row.status !== 'active') return { data: null, error: null };
      const count = Number(stmtCountActive.get(roomId).cnt);
      return { data: formatRoomSummary(row, count, 'member'), error: null };
    },
    async getRoomMembership(roomId, username) {
      const row = stmtGetMember.get(roomId, username);
      return { data: row || null, error: null };
    },
    async listRoomMembers(roomId) {
      const rows = stmtListMembers.all(roomId);
      return {
        data: rows.map((r) => ({
          username: r.username,
          role: r.role,
          joinedAt: Number(r.joined_at)
        })),
        error: null
      };
    },
    async updateRoom({ roomId, name, maxCapacity, now }) {
      return runTx(() => {
        const room = stmtGetRoom.get(roomId);
        if (!room || room.status !== 'active') {
          return { data: null, error: 'Room not found.' };
        }
        const activeCount = Number(stmtCountActive.get(roomId).cnt);
        const nextName = name !== undefined ? name : room.name;
        const nextCap = maxCapacity !== undefined ? maxCapacity : Number(room.max_capacity);
        if (nextCap < activeCount) {
          return {
            data: null,
            error: `Capacity cannot be lower than the current member count (${activeCount}).`
          };
        }
        stmtUpdateRoom.run(nextName, nextCap, now, roomId);
        const updated = stmtGetRoom.get(roomId);
        return { data: formatRoomSummary(updated, activeCount, 'owner'), error: null };
      });
    },
    async deleteRoom({ roomId, now }) {
      runTx(() => {
        stmtDeleteRoom.run(now, roomId);
        stmtRevokeRoomInvites.run(now, roomId);
      });
      return { error: null };
    },
    async createInvite({ roomId, tokenHash, createdBy, now, expiresAt, revokeExisting }) {
      const id = crypto.randomUUID();
      runTx(() => {
        if (revokeExisting) stmtRevokeRoomInvites.run(now, roomId);
        stmtInsertInvite.run(id, roomId, tokenHash, createdBy, now, expiresAt);
      });
      return {
        data: { id, roomId, createdBy, createdAt: now, expiresAt },
        error: null
      };
    },
    async listInvites({ roomId, now }) {
      const rows = stmtListInvites.all(roomId, now);
      return {
        data: rows.map((r) => ({
          id: r.id,
          roomId: r.room_id,
          createdBy: r.created_by,
          createdAt: Number(r.created_at),
          expiresAt: Number(r.expires_at)
        })),
        error: null
      };
    },
    async revokeInvite({ roomId, inviteId, now }) {
      if (inviteId) {
        const res = stmtRevokeInviteById.run(now, inviteId, roomId);
        return { revokedCount: Number(res.changes), error: null };
      }
      const res = stmtRevokeRoomInvites.run(now, roomId);
      return { revokedCount: Number(res.changes), error: null };
    },
    async joinRoomByInvite({ tokenHash, username, now }) {
      return runTx(() => {
        const invite = stmtGetInviteByHash.get(tokenHash);
        if (!invite) return { success: false, error: 'Invalid invitation code.' };
        if (invite.revoked_at !== null) {
          return { success: false, error: 'This invitation has been revoked.' };
        }
        if (Number(invite.expires_at) <= now) {
          return { success: false, error: 'This invitation has expired.' };
        }

        const room = stmtGetRoom.get(invite.room_id);
        if (!room || room.status !== 'active') {
          return { success: false, error: 'This room is no longer available.' };
        }

        const existing = stmtGetMember.get(room.id, username);
        if (existing && existing.status === 'active') {
          return { success: false, error: 'You are already a member of this room.' };
        }
        if (existing && existing.status === 'kicked') {
          return { success: false, error: 'You have been removed from this room.' };
        }

        const activeCount = Number(stmtCountActive.get(room.id).cnt);
        if (activeCount >= Number(room.max_capacity)) {
          return { success: false, error: 'This room is currently full.' };
        }

        stmtUpsertMember.run(room.id, username, 'member', now);
        return {
          success: true,
          room: formatRoomSummary(room, activeCount + 1, 'member')
        };
      });
    },
    async setMemberStatus({ roomId, username, status }) {
      const res = stmtSetMemberStatus.run(status, roomId, username);
      return { updated: Number(res.changes) > 0, error: null };
    },
    async insertRoomMessage({ roomId, username, text, timestamp, cleanReply }) {
      const result = stmtInsertRoomMsg.run(
        roomId,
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
          roomId,
          username,
          text,
          timestamp,
          replyTo: cleanReply,
          reactions: {}
        },
        error: null
      };
    },
    async getRoomMessages(roomId, limit = 100) {
      const rows = stmtGetRoomMsgs.all(roomId, limit).reverse();
      const ids = rows.map((r) => Number(r.id));
      let rxByMsg = new Map();
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',');
        const rxRows = sqliteDb
          .prepare(
            `SELECT message_id, username, emoji FROM room_reactions WHERE message_id IN (${placeholders})`
          )
          .all(...ids);
        rxByMsg = buildReactionMapFromRows(rxRows);
      }
      return {
        data: rows.map((r) => formatMessageRow(r, rxByMsg.get(Number(r.id)))),
        error: null
      };
    },
    async toggleRoomReaction({ roomId, messageId, username, emoji }) {
      const msg = stmtGetRoomMsgById.get(messageId);
      if (!msg || msg.room_id !== roomId) {
        return { found: false, reacted: false, reactions: {}, error: null };
      }
      const exists = stmtCheckRx.get(messageId, username, emoji);
      let reacted;
      if (exists) {
        stmtDelRx.run(messageId, username, emoji);
        reacted = false;
      } else {
        stmtAddRx.run(messageId, username, emoji);
        reacted = true;
      }
      const rows = stmtGetRx.all(messageId);
      return { found: true, reacted, reactions: groupReactions(rows), error: null };
    }
  };
}

module.exports = { createSqliteRoomOps };
