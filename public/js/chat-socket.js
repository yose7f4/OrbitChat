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
      state.currentToken = data.token;
      localStorage.setItem('orbit_chat_username', state.currentUser);
      localStorage.setItem('orbit_chat_token', state.currentToken);

      dom.currentUsernameBadge.textContent = `@${state.currentUser}`;
      dom.authModal.classList.add('hidden');
      dom.app.classList.remove('hidden');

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

    socket.on('reaction:update', (data) => {
      if (!data || !data.messageId) return;
      updateRowReactions(data.messageId, data.reactions || {});
    });

    socket.on('chat:system', (data) => {
      appendSystemNotice(data.text);
    });

    socket.on('presence:update', (data) => {
      if (data.onlineUsers) {
        updateUsers(data.onlineUsers);
      }
    });

    socket.on('typing:update', (data) => {
      if (data.username === state.currentUser) return;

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
      state.socket.emit('typing:start');
    }

    clearTimeout(state.typingTimeout);
    state.typingTimeout = setTimeout(() => {
      if (state.isCurrentlyTyping) {
        state.isCurrentlyTyping = false;
        state.socket.emit('typing:stop');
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

    state.socket.emit('chat:send', { text, clientMsgId, replyTo: replyPayload });
    if (state.activeReply) clearReplyTarget();
    dom.messageInput.value = '';
    state.lastMsgValueLen = 0;
    if (dom.messageInput.style.height && dom.messageInput.style.height !== 'auto') {
      dom.messageInput.style.height = 'auto';
    }

    if (state.isCurrentlyTyping) {
      state.isCurrentlyTyping = false;
      clearTimeout(state.typingTimeout);
      state.socket.emit('typing:stop');
    }

    dom.messageInput.focus();
  });

  if (state.currentUser && state.currentToken) {
    dom.usernameInput.value = state.currentUser;
    dom.charNum.textContent = state.currentUser.length;
    initSocket(state.currentUser, state.currentToken);
  }
})(window.OrbitChat);
