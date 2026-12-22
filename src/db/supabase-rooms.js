const crypto = require('node:crypto');
const {
  buildReactionMapFromRows,
  groupReactions,
  formatMessageRow,
  formatRoomSummary
} = require('./normalize');

function createSupabaseRoomOps(supabase, logger) {
  return {
    async createRoom({ ownerUsername, name, maxCapacity, now }) {
      const id = crypto.randomUUID();
      const { data, error } = await supabase
        .from('orbit_rooms')
        .insert({
          id,
          owner_username: ownerUsername,
          name,
          max_capacity: maxCapacity,
          status: 'active',
          created_at: now,
          updated_at: now
        })
        .select('*')
        .single();
      if (error) {
        logger?.error('supabase_create_room_failed', { error });
        return { data: null, error };
      }
      const { error: memErr } = await supabase.from('orbit_room_members').insert({
        room_id: id,
        username: ownerUsername,
        role: 'owner',
        status: 'active',
        joined_at: now
      });
      if (memErr) {
        await supabase.from('orbit_rooms').delete().eq('id', id);
        logger?.error('supabase_create_room_member_failed', { error: memErr });
        return { data: null, error: memErr };
      }
      return { data: formatRoomSummary(data, 1, 'owner'), error: null };
    },

    async listUserRooms(username) {
      const { data: memberships, error } = await supabase
        .from('orbit_room_members')
        .select('room_id, role')
        .eq('username', username)
        .eq('status', 'active');
      if (error) {
        logger?.error('supabase_list_user_rooms_failed', { error });
        return { data: [], error };
      }
      if (!memberships || memberships.length === 0) return { data: [], error: null };

      const roomIds = memberships.map((m) => m.room_id);
      const roleById = new Map(memberships.map((m) => [m.room_id, m.role]));
      const [{ data: rooms, error: rErr }, { data: allMembers }] = await Promise.all([
        supabase
          .from('orbit_rooms')
          .select('*')
          .in('id', roomIds)
          .eq('status', 'active')
          .order('updated_at', { ascending: false }),
        supabase
          .from('orbit_room_members')
          .select('room_id')
          .in('room_id', roomIds)
          .eq('status', 'active')
      ]);
      if (rErr) {
        logger?.error('supabase_fetch_rooms_failed', { error: rErr });
        return { data: [], error: rErr };
      }
      const countMap = new Map();
      for (const m of allMembers || []) {
        countMap.set(m.room_id, (countMap.get(m.room_id) || 0) + 1);
      }
      return {
        data: (rooms || []).map((r) =>
          formatRoomSummary(r, countMap.get(r.id) || 0, roleById.get(r.id) || 'member')
        ),
        error: null
      };
    },

    async getRoomById(roomId) {
      const { data: room, error } = await supabase
        .from('orbit_rooms')
        .select('*')
        .eq('id', roomId)
        .eq('status', 'active')
        .maybeSingle();
      if (error || !room) return { data: null, error };
      const { count } = await supabase
        .from('orbit_room_members')
        .select('username', { count: 'exact', head: true })
        .eq('room_id', roomId)
        .eq('status', 'active');
      return { data: formatRoomSummary(room, count || 0, 'member'), error: null };
    },

    async getRoomMembership(roomId, username) {
      const { data, error } = await supabase
        .from('orbit_room_members')
        .select('room_id, username, role, status, joined_at')
        .eq('room_id', roomId)
        .eq('username', username)
        .maybeSingle();
      if (error) {
        logger?.error('supabase_get_room_membership_failed', { error });
        return { data: null, error };
      }
      return { data: data || null, error: null };
    },

    async listRoomMembers(roomId) {
      const { data, error } = await supabase
        .from('orbit_room_members')
        .select('username, role, joined_at')
        .eq('room_id', roomId)
        .eq('status', 'active')
        .order('joined_at', { ascending: true });
      if (error) {
        logger?.error('supabase_list_room_members_failed', { error });
        return { data: [], error };
      }
      const sorted = (data || []).sort((a, b) => {
        if (a.role === b.role) return Number(a.joined_at) - Number(b.joined_at);
        return a.role === 'owner' ? -1 : 1;
      });
      return {
        data: sorted.map((r) => ({
          username: r.username,
          role: r.role,
          joinedAt: Number(r.joined_at)
        })),
        error: null
      };
    },

    async updateRoom({ roomId, name, maxCapacity, now }) {
      const { data: room } = await supabase
        .from('orbit_rooms')
        .select('*')
        .eq('id', roomId)
        .eq('status', 'active')
        .maybeSingle();
      if (!room) return { data: null, error: 'Room not found.' };

      const { count } = await supabase
        .from('orbit_room_members')
        .select('username', { count: 'exact', head: true })
        .eq('room_id', roomId)
        .eq('status', 'active');
      const activeCount = count || 0;
      const nextCap = maxCapacity !== undefined ? maxCapacity : Number(room.max_capacity);
      if (nextCap < activeCount) {
        return {
          data: null,
          error: `Capacity cannot be lower than the current member count (${activeCount}).`
        };
      }
      const nextName = name !== undefined ? name : room.name;
      const { data: updated, error } = await supabase
        .from('orbit_rooms')
        .update({ name: nextName, max_capacity: nextCap, updated_at: now })
        .eq('id', roomId)
        .select('*')
        .single();
      if (error) {
        logger?.error('supabase_update_room_failed', { error });
        return { data: null, error: 'Could not update room settings.' };
      }
      return { data: formatRoomSummary(updated, activeCount, 'owner'), error: null };
    },

    async deleteRoom({ roomId, now }) {
      const { error } = await supabase
        .from('orbit_rooms')
        .update({ status: 'deleted', updated_at: now })
        .eq('id', roomId);
      if (error) {
        logger?.error('supabase_delete_room_failed', { error });
        return { error };
      }
      await supabase
        .from('orbit_room_invitations')
        .update({ revoked_at: now })
        .eq('room_id', roomId)
        .is('revoked_at', null);
      return { error: null };
    },

    async createInvite({ roomId, tokenHash, createdBy, now, expiresAt, revokeExisting }) {
      if (revokeExisting) {
        await supabase
          .from('orbit_room_invitations')
          .update({ revoked_at: now })
          .eq('room_id', roomId)
          .is('revoked_at', null);
      }
      const id = crypto.randomUUID();
      const { error } = await supabase.from('orbit_room_invitations').insert({
        id,
        room_id: roomId,
        token_hash: tokenHash,
        created_by: createdBy,
        created_at: now,
        expires_at: expiresAt
      });
      if (error) {
        logger?.error('supabase_create_invite_failed', { error });
        return { data: null, error };
      }
      return { data: { id, roomId, createdBy, createdAt: now, expiresAt }, error: null };
    },

    async listInvites({ roomId, now }) {
      const { data, error } = await supabase
        .from('orbit_room_invitations')
        .select('id, room_id, created_by, created_at, expires_at')
        .eq('room_id', roomId)
        .is('revoked_at', null)
        .gt('expires_at', now)
        .order('created_at', { ascending: false });
      if (error) {
        logger?.error('supabase_list_invites_failed', { error });
        return { data: [], error };
      }
      return {
        data: (data || []).map((r) => ({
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
      let query = supabase
        .from('orbit_room_invitations')
        .update({ revoked_at: now })
        .eq('room_id', roomId)
        .is('revoked_at', null);
      if (inviteId) query = query.eq('id', inviteId);
      const { data, error } = await query.select('id');
      if (error) {
        logger?.error('supabase_revoke_invite_failed', { error });
        return { revokedCount: 0, error };
      }
      return { revokedCount: (data || []).length, error: null };
    },

    async joinRoomByInvite({ tokenHash, username, now }) {
      const { data, error } = await supabase.rpc('orbit_join_room_by_invite', {
        p_token_hash: tokenHash,
        p_username: username,
        p_now: now
      });
      if (error) {
        logger?.error('supabase_join_room_rpc_failed', { error });
        return { success: false, error: 'Unable to join room right now.' };
      }
      return data || { success: false, error: 'Unable to join room right now.' };
    },

    async setMemberStatus({ roomId, username, status }) {
      const { data, error } = await supabase
        .from('orbit_room_members')
        .update({ status })
        .eq('room_id', roomId)
        .eq('username', username)
        .select('username');
      if (error) {
        logger?.error('supabase_set_member_status_failed', { error });
        return { updated: false, error };
      }
      return { updated: (data || []).length > 0, error: null };
    },

    async insertRoomMessage({ roomId, username, text, timestamp, cleanReply }) {
      const { data, error } = await supabase
        .from('orbit_room_messages')
        .insert({
          room_id: roomId,
          username,
          text,
          timestamp,
          reply_to_id: cleanReply ? cleanReply.id : null,
          reply_to_username: cleanReply ? cleanReply.username : null,
          reply_to_text: cleanReply ? cleanReply.text : null
        })
        .select(
          'id, room_id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text'
        )
        .single();
      if (error) {
        logger?.error('supabase_insert_room_message_failed', { error });
        return { data: null, error };
      }
      return { data: formatMessageRow(data, {}), error: null };
    },

    async getRoomMessages(roomId, limit = 100) {
      const { data, error } = await supabase
        .from('orbit_room_messages')
        .select(
          'id, room_id, username, text, timestamp, reply_to_id, reply_to_username, reply_to_text'
        )
        .eq('room_id', roomId)
        .is('deleted_at', null)
        .order('id', { ascending: false })
        .limit(limit);
      if (error) {
        logger?.error('supabase_get_room_messages_failed', { error });
        return { data: [], error };
      }
      const rawRows = (data || []).reverse();
      const ids = rawRows.map((r) => Number(r.id));
      let rxByMsg = new Map();
      if (ids.length > 0) {
        const { data: rxData, error: rxErr } = await supabase
          .from('orbit_room_reactions')
          .select('message_id, username, emoji')
          .in('message_id', ids);
        if (!rxErr && rxData) {
          rxByMsg = buildReactionMapFromRows(rxData);
        }
      }
      return {
        data: rawRows.map((r) => formatMessageRow(r, rxByMsg.get(Number(r.id)))),
        error: null
      };
    },

    async toggleRoomReaction({ roomId, messageId, username, emoji }) {
      const { data: msg } = await supabase
        .from('orbit_room_messages')
        .select('id, room_id')
        .eq('id', messageId)
        .is('deleted_at', null)
        .maybeSingle();
      if (!msg || msg.room_id !== roomId) {
        return { found: false, reacted: false, reactions: {}, error: null };
      }
      const { data: existing, error: checkErr } = await supabase
        .from('orbit_room_reactions')
        .select('emoji')
        .eq('message_id', messageId)
        .eq('username', username)
        .eq('emoji', emoji)
        .maybeSingle();
      if (checkErr) {
        logger?.error('supabase_room_reaction_check_failed', { error: checkErr });
        return { found: true, reacted: false, reactions: {}, error: checkErr };
      }
      let reacted;
      if (existing) {
        const { error: delErr } = await supabase
          .from('orbit_room_reactions')
          .delete()
          .eq('message_id', messageId)
          .eq('username', username)
          .eq('emoji', emoji);
        if (delErr) {
          logger?.error('supabase_room_reaction_delete_failed', { error: delErr });
          return { found: true, reacted: false, reactions: {}, error: delErr };
        }
        reacted = false;
      } else {
        const { error: insErr } = await supabase
          .from('orbit_room_reactions')
          .insert({ message_id: messageId, username, emoji });
        if (insErr && insErr.code !== '23505') {
          logger?.error('supabase_room_reaction_insert_failed', { error: insErr });
          return { found: true, reacted: false, reactions: {}, error: insErr };
        }
        reacted = true;
      }
      const { data: allRows } = await supabase
        .from('orbit_room_reactions')
        .select('username, emoji')
        .eq('message_id', messageId);
      return { found: true, reacted, reactions: groupReactions(allRows || []), error: null };
    }
  };
}

module.exports = { createSupabaseRoomOps };
