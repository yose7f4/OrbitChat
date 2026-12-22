// OrbitChat Client — Private Rooms Socket.io Events & Invite Deep-Link Handler
(function (ctx) {
  'use strict';

  const { state, rooms, playBeep, appendMessage, updateRowReactions } = ctx;

  // Capture ?invite=<code> query parameter without auto-joining before auth
  try {
    const params = new URLSearchParams(window.location.search);
    const inv = params.get('invite');
    if (inv && inv.trim().length >= 8) {
      state.pendingInviteCode = inv.trim();
      sessionStorage.setItem('orbit_pending_invite', state.pendingInviteCode);
      window.history.replaceState({}, document.title, window.location.pathname);
    } else {
      state.pendingInviteCode = sessionStorage.getItem('orbit_pending_invite') || '';
    }
  } catch {
    state.pendingInviteCode = '';
  }

  function openRoomSession(data) {
    state.activeRoomId = data.room.id;
    state.activeRoom = data.room;
    state.activeRoomMembers = data.members || [];
    state.activeRoomInvites = data.invites || [];
    state.activeTypers.clear();
    ctx.dom.typingIndicator.classList.add('hidden');
    ctx.clearReplyTarget();
    rooms.upsertRoomSummary(data.room);
    rooms.renderRoomBanner();
    rooms.renderMessagesList(data.messages || []);
    rooms.renderRoomMembersSidebar();
  }

  function bindRoomSocketEvents(socket) {
    socket.on('verification:update', (data) => {
      if (data && typeof data.isVerified === 'boolean') {
        const was = state.isVerified;
        state.isVerified = data.isVerified;
        if (!was && state.isVerified) {
          rooms.showToast('Private room creation is now unlocked for your account.');
        }
      }
    });

    socket.on('rooms:list:result', (data) => {
      if (!data) return;
      state.rooms = Array.isArray(data.rooms) ? data.rooms : [];
      if (typeof data.isVerified === 'boolean') state.isVerified = data.isVerified;
      rooms.renderChannelBar();
    });

    socket.on('room:created', (data) => {
      rooms.closeModalEl(rooms.dom.createModal);
      if (!data || !data.room) return;
      openRoomSession({
        room: data.room,
        members: [{ username: state.currentUser, role: 'owner', online: true }],
        messages: [],
        invites: data.invite ? [data.invite] : []
      });
      rooms.showToast(`Created "${data.room.name}"`);
      if (data.invite) {
        rooms.renderSettingsModal();
        rooms.showGeneratedInvite(data.invite);
        rooms.openModalEl(rooms.dom.settingsModal);
      }
    });

    socket.on('room:opened', (data) => {
      if (!data || !data.room) return;
      openRoomSession(data);
    });

    socket.on('room:joined', (data) => {
      state.pendingInviteCode = '';
      try {
        sessionStorage.removeItem('orbit_pending_invite');
      } catch {
        // Ignore storage errors
      }
      rooms.closeModalEl(rooms.dom.joinModal);
      if (!data || !data.room) return;
      openRoomSession(data);
      rooms.showToast(`Joined "${data.room.name}"`);
    });

    socket.on('room:updated', (data) => {
      if (!data || !data.room) return;
      rooms.upsertRoomSummary(data.room);
      if (state.activeRoomId === data.room.id) {
        state.activeRoom = { ...state.activeRoom, ...data.room };
        rooms.renderRoomBanner();
        rooms.renderRoomMembersSidebar();
        if (!rooms.dom.settingsModal.classList.contains('hidden')) {
          rooms.renderSettingsModal();
        }
      }
      rooms.showToast('Room updated.');
    });

    socket.on('room:deleted', (data) => {
      if (!data || !data.roomId) return;
      rooms.removeRoomSummary(data.roomId);
      rooms.showToast('Room was closed by the owner.', true);
    });

    socket.on('room:kicked', (data) => {
      if (!data || !data.roomId) return;
      rooms.removeRoomSummary(data.roomId);
      rooms.showToast(data.error || 'You were removed from the room.', true);
    });

    socket.on('room:left', (data) => {
      if (!data || !data.roomId) return;
      rooms.removeRoomSummary(data.roomId);
      rooms.showToast('Left room.');
    });

    socket.on('room:members:update', (data) => {
      if (!data || data.roomId !== state.activeRoomId) return;
      if (Array.isArray(data.members)) {
        state.activeRoomMembers = data.members;
      } else if (Array.isArray(data.onlineUsers)) {
        const onlineSet = new Set(data.onlineUsers);
        state.activeRoomMembers = state.activeRoomMembers.map((m) => ({
          ...m,
          online: onlineSet.has(m.username)
        }));
      }
      if (typeof data.memberCount === 'number' && state.activeRoom) {
        state.activeRoom.memberCount = data.memberCount;
        rooms.upsertRoomSummary(state.activeRoom);
      }
      rooms.renderRoomBanner();
      rooms.renderRoomMembersSidebar();
      if (!rooms.dom.settingsModal.classList.contains('hidden')) {
        rooms.renderSettingsModal();
      }
    });

    socket.on('room:invite:created', (data) => {
      if (!data || data.roomId !== state.activeRoomId) return;
      state.activeRoomInvites = data.invites || [];
      rooms.renderSettingsModal();
      rooms.showGeneratedInvite(data.invite);
      rooms.showToast('Invitation generated.');
    });

    socket.on('room:invite:list:result', (data) => {
      if (!data || data.roomId !== state.activeRoomId) return;
      state.activeRoomInvites = data.invites || [];
      rooms.renderSettingsModal();
    });

    socket.on('room:invite:revoked', (data) => {
      if (!data || data.roomId !== state.activeRoomId) return;
      state.activeRoomInvites = data.invites || [];
      rooms.renderSettingsModal();
      rooms.showToast('Invitation revoked.');
    });

    socket.on('room:message', (msg) => {
      if (!msg || msg.roomId !== state.activeRoomId) return;
      if (msg.clientMsgId && state.pendingRows.has(msg.clientMsgId)) {
        const row = state.pendingRows.get(msg.clientMsgId);
        state.pendingRows.delete(msg.clientMsgId);
        const realId = String(msg.id);
        const timeStr = ctx.formatTime(msg.timestamp);
        row.setAttribute('data-id', realId);
        row.setAttribute('data-time', timeStr);
        const tsEl = row.querySelector('.log-timestamp');
        if (tsEl) tsEl.textContent = timeStr;
        const rxEl = row.querySelector('.log-reactions');
        if (rxEl) rxEl.setAttribute('data-msg-id', realId);
        if (state.reactionMap.has(msg.clientMsgId)) {
          const pendingRx = state.reactionMap.get(msg.clientMsgId);
          state.reactionMap.delete(msg.clientMsgId);
          state.reactionMap.set(realId, pendingRx);
        }
        return;
      }
      const isOwn = msg.username === state.currentUser;
      appendMessage(msg, isOwn, ctx.dom.messagesList, true);
      if (!isOwn) playBeep();
    });

    socket.on('room:reaction:update', (data) => {
      if (!data || data.roomId !== state.activeRoomId) return;
      updateRowReactions(data.messageId, data.reactions || {});
    });

    socket.on('room:error', (data) => {
      const msg = (data && data.error) || 'Room action failed.';
      const ev = data && data.event;
      if (ev === 'room:create') {
        rooms.closeModalEl(rooms.dom.createModal);
        if (msg.toLowerCase().includes('unavailable')) {
          rooms.dom.unavailableText.textContent = msg;
          rooms.openModalEl(rooms.dom.unavailableModal);
        } else {
          rooms.showInlineError(rooms.dom.createError, msg);
          rooms.openModalEl(rooms.dom.createModal);
        }
        return;
      }
      if (ev === 'room:join') {
        rooms.showInlineError(rooms.dom.joinError, msg);
        return;
      }
      if (ev === 'room:update') {
        rooms.showInlineError(rooms.dom.settingsError, msg);
        return;
      }
      rooms.showToast(msg, true);
    });
  }

  function onAuthenticatedRoomsInit(data) {
    state.isVerified = Boolean(data.isVerified);
    state.rooms = Array.isArray(data.rooms) ? data.rooms : [];
    state.globalMessages = Array.isArray(data.recentMessages) ? data.recentMessages : [];
    state.globalOnlineUsers = Array.isArray(data.onlineUsers) ? data.onlineUsers : [];
    state.activeRoomId = null;
    state.activeRoom = null;
    state.activeRoomMembers = [];
    rooms.renderChannelBar();
    rooms.renderRoomBanner();

    if (state.pendingInviteCode) {
      rooms.dom.inviteCodeInput.value = state.pendingInviteCode;
      rooms.openModalEl(rooms.dom.joinModal);
    }
  }

  ctx.roomsSocket = { bindRoomSocketEvents, onAuthenticatedRoomsInit };
})(window.OrbitChat);
