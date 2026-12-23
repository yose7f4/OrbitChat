// OrbitChat Client — Socket.io Connection, Auth & Composer Wiring
(function (ctx) {
  'use strict';

  const {
    dom,
    state,
    formatTime,
    playBeep,
    clearReplyTarget,
    scrollToBottom,
    updateRowReactions,
    appendMessage,
    appendSystemNotice,
    updateUsers,
    renderSkeletons,
    showError,
    clearError
  } = ctx;

  function initSocket(username, token, isFormSubmit = false) {
    if (state.socket) {
      state.socket.disconnect();
    }

    if (dom.authModal.classList.contains('hidden')) {
      renderSkeletons();
    }
    const socket = io({
      transports: ['websocket', 'polling'],
      tryAllTransports: true
    });
    state.socket = socket;
    if (ctx.roomsSocket) {
      ctx.roomsSocket.bindRoomSocketEvents(socket);
    }

    socket.on('connect', () => {
      dom.connIndicator.className = 'status-indicator live';
      dom.connStatus.textContent = 'CONNECTED';
      socket.emit('auth:login', { username, token });
    });

    socket.on('connect_error', () => {
      if (isFormSubmit && !dom.authModal.classList.contains('hidden')) {
        dom.claimBtn.disabled = false;
        dom.claimBtn.querySelector('span').textContent = 'Join';
        showError('Connection error. Server may be starting.');
        socket.disconnect();
      }
    });

    socket.on('auth:success', (data) => {
      isFormSubmit = false;
      dom.claimBtn.disabled = false;
      dom.claimBtn.querySelector('span').textContent = 'Join';

      state.currentUser = data.username;
      const resolvedToken = data.token || token || '';
      if (resolvedToken) {
        state.currentToken = resolvedToken;
        localStorage.setItem('orbit_chat_token', state.currentToken);
      } else {
        state.currentToken = '';
        localStorage.removeItem('orbit_chat_token');
      }
      localStorage.setItem('orbit_chat_username', state.currentUser);

      dom.currentUsernameBadge.textContent = `@${state.currentUser}`;
      dom.authModal.classList.add('hidden');
      dom.app.classList.remove('hidden');

      if (ctx.roomsSocket) {
        ctx.roomsSocket.onAuthenticatedRoomsInit(data);
      }

      state.pendingRows.clear();
      state.reactionMap.clear();
      state.lastMessageSender = null;
      state.lastMessageTime = 0;
      state.lastMessageDateStr = '';

      if (data.recentMessages && data.recentMessages.length > 0) {
        const frag = document.createDocumentFragment();
        const msgs = data.recentMessages;
        for (let i = 0; i < msgs.length; i++) {
          const msg = msgs[i];
          appendMessage(msg, msg.username === state.currentUser, frag, false);
        }
        dom.messagesList.replaceChildren(frag);
        dom.emptyState.classList.add('hidden');
      } else {
        dom.messagesList.replaceChildren();
        dom.emptyState.classList.remove('hidden');
      }

      if (data.onlineUsers) {
        state.globalOnlineUsers = data.onlineUsers;
        updateUsers(data.onlineUsers);
      }

      scrollToBottom(true);
      dom.messageInput.focus();
    });

    socket.on('auth:error', (data) => {
      dom.claimBtn.disabled = false;
      dom.claimBtn.querySelector('span').textContent = 'Join';
      const errMsg = data.error || 'Authentication rejected.';
      showError(errMsg);
      if (errMsg.toLowerCase().includes('private key')) {
        dom.keyInputContainer.classList.remove('collapsed');
        dom.privateKeyInput.focus();
      }
      dom.authModal.classList.remove('hidden');
      dom.app.classList.add('hidden');
      if (isFormSubmit) {
        isFormSubmit = false;
        socket.disconnect();
      }
    });

    socket.on('chat:message', (msg) => {
      state.globalMessages.push(msg);
      if (state.globalMessages.length > 100) state.globalMessages.shift();
      if (state.activeRoomId) return;

      if (msg.clientMsgId && state.pendingRows.has(msg.clientMsgId)) {
        const pendingRow = state.pendingRows.get(msg.clientMsgId);
        state.pendingRows.delete(msg.clientMsgId);
        const realId = String(msg.id);
        const timeStr = formatTime(msg.timestamp);
        pendingRow.setAttribute('data-id', realId);
        pendingRow.setAttribute('data-time', timeStr);
        const tsEl = pendingRow.querySelector('.log-timestamp');
        if (tsEl) tsEl.textContent = timeStr;
        const rxEl = pendingRow.querySelector('.log-reactions');
        if (rxEl) rxEl.setAttribute('data-msg-id', realId);
        if (state.reactionMap.has(msg.clientMsgId)) {
          const pendingRx = state.reactionMap.get(msg.clientMsgId);
          state.reactionMap.delete(msg.clientMsgId);
          state.reactionMap.set(realId, pendingRx);
        }
        return;
      }

      const isOwn = msg.username === state.currentUser;
      appendMessage(msg, isOwn, dom.messagesList, true);
      if (!isOwn) {
        playBeep();
      }
    });

    socket.on('chat:deleted', (data) => {
      if (!data || !data.messageId) return;
      state.globalMessages = state.globalMessages.filter((m) => m.id !== data.messageId);
      if (state.activeRoomId) return;
      const el = dom.messagesList.querySelector(
        `.log-row[data-id="${CSS.escape(String(data.messageId))}"]`
      );
      if (el) el.remove();
    });

    socket.on('chat:error', (data) => {
      if (ctx.rooms && data && data.error) {
        ctx.rooms.showToast(data.error, true);
      }
    });

    socket.on('reaction:update', (data) => {
      if (!data || !data.messageId) return;
      const gMsg = state.globalMessages.find((m) => m.id === data.messageId);
      if (gMsg) gMsg.reactions = data.reactions || {};
      if (state.activeRoomId) return;
      updateRowReactions(data.messageId, data.reactions || {});
    });

    socket.on('chat:system', (data) => {
      if (state.activeRoomId) return;
      appendSystemNotice(data.text);
    });

    socket.on('presence:update', (data) => {
      if (data.onlineUsers) {
        state.globalOnlineUsers = data.onlineUsers;
        if (!state.activeRoomId) updateUsers(data.onlineUsers);
      }
    });

    socket.on('typing:update', (data) => {
      if (data.username === state.currentUser) return;
      if ((data.roomId || null) !== (state.activeRoomId || null)) return;

      if (data.isTyping) {
        state.activeTypers.add(data.username);
      } else {
        state.activeTypers.delete(data.username);
      }

      if (state.activeTypers.size > 0) {
        const names = Array.from(state.activeTypers);
        if (names.length === 1) {
          dom.typingText.textContent = `${names[0]} is typing`;
        } else if (names.length === 2) {
          dom.typingText.textContent = `${names[0]} and ${names[1]} are typing`;
        } else {
          dom.typingText.textContent = 'multiple users are typing';
        }
        dom.typingIndicator.classList.remove('hidden');
      } else {
        dom.typingIndicator.classList.add('hidden');
      }
    });

    socket.on('disconnect', () => {
      dom.connIndicator.className = 'status-indicator offline';
      dom.connStatus.textContent = 'OFFLINE';
    });
  }

  dom.usernameInput.addEventListener('input', () => {
    dom.charNum.textContent = dom.usernameInput.value.length;
    clearError();
  });

  dom.toggleKeyBtn.addEventListener('click', () => {
    dom.keyInputContainer.classList.toggle('collapsed');
    if (!dom.keyInputContainer.classList.contains('collapsed')) {
      dom.privateKeyInput.focus();
    }
  });

  dom.authForm.addEventListener('submit', () => {
    clearError();
    const handle = dom.usernameInput.value.trim();
    const key = dom.privateKeyInput.value.trim();

    if (!handle) {
      showError('Handle is required.');
      return;
    }

    if (handle.length > 20) {
      showError('Handle must be 20 characters or fewer.');
      return;
    }

    dom.claimBtn.disabled = true;
    dom.claimBtn.querySelector('span').textContent = 'Connecting...';
    initSocket(handle, key || null, true);
  });

  dom.messageInput.addEventListener('input', () => {
    const val = dom.messageInput.value;
    const len = val.length;
    if (len === 0) {
      if (dom.messageInput.style.height && dom.messageInput.style.height !== 'auto') {
        dom.messageInput.style.height = 'auto';
      }
    } else if (
      len < state.lastMsgValueLen ||
      val.indexOf('\n') !== -1 ||
      dom.messageInput.scrollHeight > dom.messageInput.clientHeight
    ) {
      dom.messageInput.style.height = 'auto';
      dom.messageInput.style.height = Math.min(dom.messageInput.scrollHeight, 130) + 'px';
    }
    state.lastMsgValueLen = len;

    if (!state.socket) return;
    if (!state.isCurrentlyTyping && val.trim().length > 0) {
      state.isCurrentlyTyping = true;
      state.socket.emit(
        'typing:start',
        state.activeRoomId ? { roomId: state.activeRoomId } : undefined
      );
    }

    clearTimeout(state.typingTimeout);
    state.typingTimeout = setTimeout(() => {
      if (state.isCurrentlyTyping) {
        state.isCurrentlyTyping = false;
        state.socket.emit(
          'typing:stop',
          state.activeRoomId ? { roomId: state.activeRoomId } : undefined
        );
      }
    }, 1500);
  });

  dom.messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      dom.chatForm.dispatchEvent(new Event('submit'));
    }
  });

  dom.chatForm.addEventListener('submit', () => {
    const text = dom.messageInput.value.trim();
    if (!text || !state.socket) return;

    const replyPayload = state.activeReply ? { ...state.activeReply } : null;
    const clientMsgId = 'c_' + ++state.clientMsgSeq;
    const optimisticMsg = {
      id: clientMsgId,
      username: state.currentUser,
      text,
      timestamp: Date.now(),
      replyTo: replyPayload,
      reactions: {}
    };
    const row = appendMessage(optimisticMsg, true, dom.messagesList, true);
    state.pendingRows.set(clientMsgId, row);

    if (state.activeRoomId) {
      state.socket.emit('room:message:send', {
        roomId: state.activeRoomId,
        text,
        clientMsgId,
        replyTo: replyPayload
      });
    } else {
      state.socket.emit('chat:send', { text, clientMsgId, replyTo: replyPayload });
    }
    if (state.activeReply) clearReplyTarget();
    dom.messageInput.value = '';
    state.lastMsgValueLen = 0;
    if (dom.messageInput.style.height && dom.messageInput.style.height !== 'auto') {
      dom.messageInput.style.height = 'auto';
    }

    if (state.isCurrentlyTyping) {
      state.isCurrentlyTyping = false;
      clearTimeout(state.typingTimeout);
      state.socket.emit(
        'typing:stop',
        state.activeRoomId ? { roomId: state.activeRoomId } : undefined
      );
    }

    dom.messageInput.focus();
  });

  if (state.currentUser && state.currentToken) {
    dom.usernameInput.value = state.currentUser;
    dom.charNum.textContent = state.currentUser.length;
    initSocket(state.currentUser, state.currentToken);
  }
})(window.OrbitChat);
