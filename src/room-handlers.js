const {
  parseRoomCreatePayload,
  parseRoomUpdatePayload,
  parseRoomOpenPayload,
  parseRoomInviteCreatePayload,
  parseRoomInviteRevokePayload,
  parseRoomJoinPayload,
  parseRoomKickPayload,
  parseRoomMessageSendPayload,
  parseRoomReactionTogglePayload
} = require('./validation');
const { getClientIp } = require('./security');

const roomChannel = (roomId) => `room:${roomId}`;

function createRoomPresenceTracker() {
  // Map<roomId, Map<username, Set<socketId>>>
  const rooms = new Map();

  function add(roomId, username, socketId) {
    if (!rooms.has(roomId)) rooms.set(roomId, new Map());
    const users = rooms.get(roomId);
    if (!users.has(username)) users.set(username, new Set());
    users.get(username).add(socketId);
  }

  function remove(roomId, username, socketId) {
    const users = rooms.get(roomId);
    if (!users) return;
    const set = users.get(username);
    if (set) {
      set.delete(socketId);
      if (set.size === 0) users.delete(username);
    }
    if (users.size === 0) rooms.delete(roomId);
  }

  function removeUser(roomId, username) {
    const users = rooms.get(roomId);
    if (!users) return;
    users.delete(username);
    if (users.size === 0) rooms.delete(roomId);
  }

  function deleteRoom(roomId) {
    rooms.delete(roomId);
  }

  function getOnlineUsernames(roomId) {
    const users = rooms.get(roomId);
    return users ? Array.from(users.keys()) : [];
  }

  function annotateMembers(roomId, members) {
    const online = new Set(getOnlineUsernames(roomId));
    return members.map((m) => ({ ...m, online: online.has(m.username) }));
  }

  return { add, remove, removeUser, deleteRoom, getOnlineUsernames, annotateMembers };
}

function registerRoomHandlers({
  socket,
  io,
  db,
  logger,
  userSockets,
  roomPresence,
  limiters,
  getCurrentUser,
  joinedRooms
}) {
  const requireAuth = (eventName) => {
    const user = getCurrentUser();
    if (!user) {
      socket.emit('room:error', { event: eventName, error: 'You must be signed in.' });
      return null;
    }
    return user;
  };

  function emitRoomMembersUpdate(roomId, members, roomMeta = null) {
    const annotated = roomPresence.annotateMembers(roomId, members);
    const onlineUsers = roomPresence.getOnlineUsernames(roomId);
    io.to(roomChannel(roomId)).emit('room:members:update', {
      roomId,
      members: annotated,
      onlineUsers,
      memberCount: annotated.length,
      maxCapacity: roomMeta ? roomMeta.maxCapacity : undefined
    });
  }

  function evictUserFromRoom(roomId, targetUsername, reasonEvent, payload) {
    const targetSockets = userSockets.get(targetUsername);
    roomPresence.removeUser(roomId, targetUsername);
    if (!targetSockets) return;
    for (const sid of targetSockets) {
      const targetSock = io.sockets.sockets.get(sid);
      if (!targetSock) continue;
      targetSock.leave(roomChannel(roomId));
      targetSock.data.joinedRooms?.delete(roomId);
      targetSock.emit(reasonEvent, payload);
    }
  }

  socket.on('rooms:list', async () => {
    const user = requireAuth('rooms:list');
    if (!user) return;
    try {
      const rooms = await db.listUserRooms(user);
      const isVerified = await db.isUserVerified(user);
      socket.emit('rooms:list:result', { rooms, isVerified });
    } catch (err) {
      logger.error('rooms_list_error', { error: err, user });
      socket.emit('room:error', { event: 'rooms:list', error: 'Could not load rooms.' });
    }
  });

  socket.on('room:create', async (payload) => {
    const user = requireAuth('room:create');
    if (!user) return;
    const rate = limiters.roomCreate.consume(user);
    if (!rate.allowed) {
      return socket.emit('room:error', {
        event: 'room:create',
        error: `Please wait ${rate.retryAfterSec}s before creating another room.`
      });
    }
    const parsed = parseRoomCreatePayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:create', error: parsed.error });
    }
    try {
      const res = await db.createRoom(user, parsed.data);
      if (!res.success) {
        return socket.emit('room:error', { event: 'room:create', error: res.error });
      }
      socket.join(roomChannel(res.room.id));
      joinedRooms.add(res.room.id);
      roomPresence.add(res.room.id, user, socket.id);
      socket.emit('room:created', { room: res.room, invite: res.invite });
    } catch (err) {
      logger.error('room_create_error', { error: err, user });
      socket.emit('room:error', { event: 'room:create', error: 'Could not create room.' });
    }
  });

  socket.on('room:open', async (payload) => {
    const user = requireAuth('room:open');
    if (!user) return;
    const parsed = parseRoomOpenPayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:open', error: parsed.error });
    }
    try {
      const res = await db.openRoom(parsed.data.roomId, user, 100);
      if (!res.success) {
        return socket.emit('room:error', {
          event: 'room:open',
          roomId: parsed.data.roomId,
          error: res.error
        });
      }
      socket.join(roomChannel(res.room.id));
      joinedRooms.add(res.room.id);
      roomPresence.add(res.room.id, user, socket.id);

      const members = roomPresence.annotateMembers(res.room.id, res.members);
      socket.emit('room:opened', {
        room: res.room,
        members,
        onlineUsers: roomPresence.getOnlineUsernames(res.room.id),
        messages: res.messages,
        invites: res.invites
      });
      socket.to(roomChannel(res.room.id)).emit('room:members:update', {
        roomId: res.room.id,
        members,
        onlineUsers: roomPresence.getOnlineUsernames(res.room.id),
        memberCount: members.length
      });
    } catch (err) {
      logger.error('room_open_error', { error: err, user });
      socket.emit('room:error', { event: 'room:open', error: 'Could not open room.' });
    }
  });

  socket.on('room:update', async (payload) => {
    const user = requireAuth('room:update');
    if (!user) return;
    const parsed = parseRoomUpdatePayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:update', error: parsed.error });
    }
    try {
      const res = await db.updateRoom(parsed.data.roomId, user, parsed.data);
      if (!res.success) {
        return socket.emit('room:error', {
          event: 'room:update',
          roomId: parsed.data.roomId,
          error: res.error
        });
      }
      io.to(roomChannel(res.room.id)).emit('room:updated', { room: res.room });
    } catch (err) {
      logger.error('room_update_error', { error: err, user });
      socket.emit('room:error', { event: 'room:update', error: 'Could not update room.' });
    }
  });

  socket.on('room:delete', async (payload) => {
    const user = requireAuth('room:delete');
    if (!user) return;
    const parsed = parseRoomOpenPayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:delete', error: parsed.error });
    }
    try {
      const { roomId } = parsed.data;
      const res = await db.deleteRoom(roomId, user);
      if (!res.success) {
        return socket.emit('room:error', { event: 'room:delete', roomId, error: res.error });
      }
      const ch = roomChannel(roomId);
      io.to(ch).emit('room:deleted', { roomId });
      for (const s of io.sockets.sockets.values()) {
        if (s.data.joinedRooms?.has(roomId)) {
          s.leave(ch);
          s.data.joinedRooms.delete(roomId);
        }
      }
      roomPresence.deleteRoom(roomId);
    } catch (err) {
      logger.error('room_delete_error', { error: err, user });
      socket.emit('room:error', { event: 'room:delete', error: 'Could not delete room.' });
    }
  });

  socket.on('room:invite:create', async (payload) => {
    const user = requireAuth('room:invite:create');
    if (!user) return;
    const parsed = parseRoomInviteCreatePayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:invite:create', error: parsed.error });
    }
    try {
      const res = await db.createRoomInvite(parsed.data.roomId, user, parsed.data);
      if (!res.success) {
        return socket.emit('room:error', { event: 'room:invite:create', error: res.error });
      }
      const list = await db.listRoomInvites(parsed.data.roomId, user);
      socket.emit('room:invite:created', {
        roomId: parsed.data.roomId,
        invite: res.invite,
        invites: list.invites || []
      });
    } catch (err) {
      logger.error('room_invite_create_error', { error: err, user });
      socket.emit('room:error', { event: 'room:invite:create', error: 'Could not create invite.' });
    }
  });

  socket.on('room:invite:list', async (payload) => {
    const user = requireAuth('room:invite:list');
    if (!user) return;
    const parsed = parseRoomOpenPayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:invite:list', error: parsed.error });
    }
    const res = await db.listRoomInvites(parsed.data.roomId, user);
    if (!res.success) {
      return socket.emit('room:error', { event: 'room:invite:list', error: res.error });
    }
    socket.emit('room:invite:list:result', { roomId: parsed.data.roomId, invites: res.invites });
  });

  socket.on('room:invite:revoke', async (payload) => {
    const user = requireAuth('room:invite:revoke');
    if (!user) return;
    const parsed = parseRoomInviteRevokePayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:invite:revoke', error: parsed.error });
    }
    const res = await db.revokeRoomInvite(parsed.data.roomId, user, parsed.data.inviteId || null);
    if (!res.success) {
      return socket.emit('room:error', { event: 'room:invite:revoke', error: res.error });
    }
    const list = await db.listRoomInvites(parsed.data.roomId, user);
    socket.emit('room:invite:revoked', {
      roomId: parsed.data.roomId,
      revokedCount: res.revokedCount,
      invites: list.invites || []
    });
  });

  socket.on('room:join', async (payload) => {
    const user = requireAuth('room:join');
    if (!user) return;
    const ip = getClientIp(socket);
    const rate = limiters.inviteJoin.consume(`${ip}:${user}`);
    if (!rate.allowed) {
      return socket.emit('room:error', {
        event: 'room:join',
        error: `Too many attempts. Please wait ${rate.retryAfterSec}s.`
      });
    }
    const parsed = parseRoomJoinPayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:join', error: parsed.error });
    }
    try {
      const res = await db.joinRoomByInvite(parsed.data.code, user);
      if (!res.success) {
        return socket.emit('room:error', { event: 'room:join', error: res.error });
      }
      const room = res.room;
      socket.join(roomChannel(room.id));
      joinedRooms.add(room.id);
      roomPresence.add(room.id, user, socket.id);
      const openRes = await db.openRoom(room.id, user, 100);
      socket.emit('room:joined', {
        room: openRes.success ? openRes.room : room,
        members: openRes.success ? roomPresence.annotateMembers(room.id, openRes.members) : [],
        onlineUsers: roomPresence.getOnlineUsernames(room.id),
        messages: openRes.success ? openRes.messages : []
      });
      if (openRes.success) {
        emitRoomMembersUpdate(room.id, openRes.members, openRes.room);
      }
    } catch (err) {
      logger.error('room_join_error', { error: err, user });
      socket.emit('room:error', { event: 'room:join', error: 'Could not join room.' });
    }
  });

  socket.on('room:kick', async (payload) => {
    const user = requireAuth('room:kick');
    if (!user) return;
    const parsed = parseRoomKickPayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:kick', error: parsed.error });
    }
    try {
      const { roomId, username: targetUsername } = parsed.data;
      const res = await db.kickRoomMember(roomId, user, targetUsername);
      if (!res.success) {
        return socket.emit('room:error', { event: 'room:kick', roomId, error: res.error });
      }
      evictUserFromRoom(roomId, targetUsername, 'room:kicked', {
        roomId,
        error: 'You have been removed from this room by the owner.'
      });
      emitRoomMembersUpdate(roomId, res.members);
    } catch (err) {
      logger.error('room_kick_error', { error: err, user });
      socket.emit('room:error', { event: 'room:kick', error: 'Could not kick member.' });
    }
  });

  socket.on('room:leave', async (payload) => {
    const user = requireAuth('room:leave');
    if (!user) return;
    const parsed = parseRoomOpenPayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:leave', error: parsed.error });
    }
    try {
      const { roomId } = parsed.data;
      const res = await db.leaveRoom(roomId, user);
      if (!res.success) {
        return socket.emit('room:error', { event: 'room:leave', roomId, error: res.error });
      }
      evictUserFromRoom(roomId, user, 'room:left', { roomId });
      emitRoomMembersUpdate(roomId, res.members);
    } catch (err) {
      logger.error('room_leave_error', { error: err, user });
      socket.emit('room:error', { event: 'room:leave', error: 'Could not leave room.' });
    }
  });

  socket.on('room:message:send', async (payload) => {
    const user = requireAuth('room:message:send');
    if (!user) return;
    const rate = limiters.messageSend.consume(user);
    if (!rate.allowed) {
      return socket.emit('room:error', {
        event: 'room:message:send',
        error: 'Sending messages too quickly. Please slow down.'
      });
    }
    const parsed = parseRoomMessageSendPayload(payload);
    if (!parsed.success) {
      return socket.emit('room:error', { event: 'room:message:send', error: parsed.error });
    }
    try {
      const res = await db.saveRoomMessage(
        parsed.data.roomId,
        user,
        parsed.data.text,
        parsed.data.replyTo
      );
      if (!res.success) {
        return socket.emit('room:error', {
          event: 'room:message:send',
          roomId: parsed.data.roomId,
          error: res.error
        });
      }
      const msg = res.message;
      if (parsed.data.clientMsgId) msg.clientMsgId = parsed.data.clientMsgId;
      io.to(roomChannel(parsed.data.roomId)).emit('room:message', msg);
    } catch (err) {
      logger.error('room_message_send_error', { error: err, user });
    }
  });

  socket.on('room:reaction:toggle', async (payload) => {
    const user = requireAuth('room:reaction:toggle');
    if (!user) return;
    const rate = limiters.reactionToggle.consume(user);
    if (!rate.allowed) return;
    const parsed = parseRoomReactionTogglePayload(payload);
    if (!parsed.success) return;
    try {
      const res = await db.toggleRoomReaction(
        parsed.data.roomId,
        parsed.data.messageId,
        user,
        parsed.data.emoji
      );
      if (!res.success) {
        return socket.emit('room:error', {
          event: 'room:reaction:toggle',
          roomId: parsed.data.roomId,
          error: res.error
        });
      }
      io.to(roomChannel(res.roomId)).emit('room:reaction:update', {
        roomId: res.roomId,
        messageId: res.messageId,
        reactions: res.reactions
      });
    } catch (err) {
      logger.error('room_reaction_error', { error: err, user });
    }
  });
}

module.exports = {
  roomChannel,
  createRoomPresenceTracker,
  registerRoomHandlers
};
