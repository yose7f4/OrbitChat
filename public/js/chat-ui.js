// OrbitChat Client — UI Rendering, Reactions, Replies, Emoji Picker & Modals
(function (ctx) {
  'use strict';

  const {
    dom,
    state,
    PRESET_REACTIONS,
    EMOJI_PALETTE,
    escapeHTML,
    getMonogramStyle,
    getFirstChar,
    formatTime,
    formatDateHeader
  } = ctx;

  // Populate shared emoji picker once
  dom.emojiPopover.innerHTML = EMOJI_PALETTE.map(
    (em) =>
      `<button type="button" class="emoji-opt" data-emoji="${em}" title="${em}">${em}</button>`
  ).join('');

  function closeEmojiPicker() {
    dom.emojiPopover.classList.add('hidden');
    state.emojiPickerCtx = null;
  }

  function openEmojiPicker(anchorEl, mode, msgId = null) {
    if (
      state.emojiPickerCtx &&
      state.emojiPickerCtx.anchor === anchorEl &&
      !dom.emojiPopover.classList.contains('hidden')
    ) {
      closeEmojiPicker();
      return;
    }
    state.emojiPickerCtx = { anchor: anchorEl, mode, msgId };
    dom.emojiPopover.classList.remove('hidden');

    const rect = anchorEl.getBoundingClientRect();
    const popRect = dom.emojiPopover.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.left;
    if (mode === 'composer') {
      left = rect.right - popRect.width;
    }
    left = Math.max(8, Math.min(vw - popRect.width - 8, left));

    let top = rect.top - popRect.height - 6;
    if (top < 8) {
      top = Math.min(vh - popRect.height - 8, rect.bottom + 6);
    }

    dom.emojiPopover.style.left = `${Math.round(left)}px`;
    dom.emojiPopover.style.top = `${Math.round(top)}px`;
  }

  function insertEmojiAtCursor(emoji) {
    const start = dom.messageInput.selectionStart ?? dom.messageInput.value.length;
    const end = dom.messageInput.selectionEnd ?? dom.messageInput.value.length;
    const val = dom.messageInput.value;
    if (val.length - (end - start) + emoji.length > 1000) return;
    dom.messageInput.value = val.slice(0, start) + emoji + val.slice(end);
    const nextPos = start + emoji.length;
    dom.messageInput.focus();
    dom.messageInput.setSelectionRange(nextPos, nextPos);
    dom.messageInput.dispatchEvent(new Event('input'));
  }

  function setReplyTarget(replyObj) {
    state.activeReply = {
      id: replyObj.id,
      username: replyObj.username,
      text: replyObj.text.slice(0, 200)
    };
    dom.replyPreviewUser.textContent = `@${state.activeReply.username}`;
    dom.replyPreviewText.textContent = state.activeReply.text;
    dom.replyPreviewBar.classList.remove('hidden');
    dom.messageInput.focus();
  }

  function clearReplyTarget() {
    state.activeReply = null;
    dom.replyPreviewBar.classList.add('hidden');
    dom.replyPreviewUser.textContent = '@user';
    dom.replyPreviewText.textContent = '';
  }

  function isUserNearBottom() {
    const threshold = 90;
    const pos = dom.messagesContainer.scrollTop + dom.messagesContainer.clientHeight;
    return dom.messagesContainer.scrollHeight - pos <= threshold;
  }

  function scrollToBottom(force = false) {
    if (force || isUserNearBottom()) {
      dom.messagesContainer.scrollTop = dom.messagesContainer.scrollHeight;
      state.unreadCount = 0;
      dom.scrollBottomPill.classList.add('hidden');
    } else {
      state.unreadCount++;
      dom.scrollBottomPill.querySelector('span').textContent =
        `${state.unreadCount} new message${state.unreadCount > 1 ? 's' : ''}`;
      dom.scrollBottomPill.classList.remove('hidden');
    }
  }

  function checkDateDivider(timestamp, target = dom.messagesList) {
    const dateStr = formatDateHeader(timestamp);
    if (dateStr !== state.lastMessageDateStr) {
      state.lastMessageDateStr = dateStr;
      const div = document.createElement('div');
      div.className = 'date-divider';
      div.innerHTML = `<span class="date-divider-label font-mono">${escapeHTML(dateStr)}</span>`;
      target.appendChild(div);
    }
  }

  function buildReactionsHTML(reactionsObj = {}) {
    const emojis = [...PRESET_REACTIONS];
    for (const em of Object.keys(reactionsObj)) {
      if (!emojis.includes(em) && Array.isArray(reactionsObj[em]) && reactionsObj[em].length > 0) {
        emojis.push(em);
      }
    }

    const pills = emojis
      .map((em) => {
        const users = Array.isArray(reactionsObj[em]) ? reactionsObj[em] : [];
        const count = users.length;
        const hasReacted = state.currentUser && users.includes(state.currentUser);
        const safeEm = escapeHTML(em);
        const title = count > 0 ? `${safeEm} ${escapeHTML(users.join(', '))}` : `React ${safeEm}`;
        return `<button type="button" class="rx-pill${hasReacted ? ' reacted' : ''}" data-emoji="${safeEm}" title="${title}">${safeEm} <span class="rx-count">${count}</span></button>`;
      })
      .join('');

    return `${pills}<button type="button" class="btn-add-rx font-mono" title="Add reaction">+</button>`;
  }

  function updateRowReactions(msgId, reactionsObj) {
    const key = String(msgId);
    state.reactionMap.set(key, reactionsObj || {});
    const container = dom.messagesList.querySelector(
      `.log-reactions[data-msg-id="${CSS.escape(key)}"]`
    );
    if (container) {
      container.innerHTML = buildReactionsHTML(reactionsObj);
    }
  }

  function toggleReaction(msgId, emoji) {
    if (!state.currentUser || !emoji) return;
    const key = String(msgId);
    const currentObj = state.reactionMap.get(key) || {};
    const nextObj = {};
    for (const [em, users] of Object.entries(currentObj)) {
      nextObj[em] = Array.isArray(users) ? [...users] : [];
    }
    const list = nextObj[emoji] || [];
    const idx = list.indexOf(state.currentUser);
    if (idx >= 0) {
      list.splice(idx, 1);
      if (list.length === 0) delete nextObj[emoji];
      else nextObj[emoji] = list;
    } else {
      list.push(state.currentUser);
      nextObj[emoji] = list;
    }

    updateRowReactions(key, nextObj);

    const numId = Number(msgId);
    if (state.socket && Number.isInteger(numId) && numId > 0) {
      if (state.activeRoomId) {
        state.socket.emit('room:reaction:toggle', {
          roomId: state.activeRoomId,
          messageId: numId,
          emoji
        });
      } else {
        state.socket.emit('reaction:toggle', { messageId: numId, emoji });
      }
    }
  }

  function appendMessage(msg, isOwn = false, target = dom.messagesList, animate = true) {
    if (target === dom.messagesList) {
      dom.emptyState.classList.add('hidden');
    }
    checkDateDivider(msg.timestamp, target);

    const now = msg.timestamp;
    const hasReply = !!(msg.replyTo && (msg.replyTo.username || msg.replyTo.text));
    const isConsecutive =
      !hasReply && state.lastMessageSender === msg.username && now - state.lastMessageTime < 120000;
    state.lastMessageSender = msg.username;
    state.lastMessageTime = now;

    const row = document.createElement('div');
    row.className = `log-row${isOwn ? ' is-own' : ''}${isConsecutive ? ' group-cont' : ' group-start'}${animate ? ' is-live' : ''}`;
    const msgId = String(msg.id || 'temp_' + ++state.clientMsgSeq);
    const timeStr = formatTime(now);
    row.setAttribute('data-id', msgId);
    row.setAttribute('data-time', timeStr);
    row.setAttribute('data-username', msg.username);

    const tileStyle = getMonogramStyle(msg.username);
    const initial = escapeHTML(getFirstChar(msg.username));
    const safeUser = escapeHTML(msg.username);
    const safeText = escapeHTML(msg.text);
    const reactionsObj = msg.reactions || {};
    state.reactionMap.set(msgId, reactionsObj);

    let replyHTML = '';
    if (hasReply) {
      const rId = msg.replyTo.id ? String(msg.replyTo.id) : '';
      const rUser = escapeHTML(msg.replyTo.username || 'unknown');
      const rSnippet = escapeHTML(msg.replyTo.text || '');
      replyHTML = `
        <div class="log-reply-ref" data-reply-id="${escapeHTML(rId)}" title="Jump to original message">
          <svg class="log-reply-arrow" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M6.5 4L2.5 8l4 4M2.5 8h7a4 4 0 014 4"/>
          </svg>
          <span class="log-reply-user">@${rUser}</span>
          <span class="log-reply-snippet">${rSnippet}</span>
        </div>
      `;
    }

    row.innerHTML = `
      <button type="button" class="btn-reply" title="Reply to ${safeUser}" aria-label="Reply">
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M6.5 4L2.5 8l4 4M2.5 8h7a4 4 0 014 4"/>
        </svg>
      </button>
      <div class="log-meta-line">
        <span class="monogram-tile" style="background-color: ${tileStyle.bg}; border-color: ${tileStyle.border}; color: ${tileStyle.text};">
          ${initial}
        </span>
        <span class="log-username font-mono">${safeUser}</span>
        <span class="log-timestamp font-mono">${timeStr}</span>
      </div>
      ${replyHTML}
      <div class="log-body">${safeText}</div>
      <div class="log-reactions" data-msg-id="${msgId}">
        ${buildReactionsHTML(reactionsObj)}
      </div>
    `;

    target.appendChild(row);
    if (target === dom.messagesList) {
      scrollToBottom(isOwn);
    }
    return row;
  }

  function appendSystemNotice(text) {
    const entry = document.createElement('div');
    entry.className = 'log-system-entry font-mono';
    entry.innerHTML = `<span class="sys-bullet">■</span><span>${escapeHTML(text)}</span>`;
    dom.messagesList.appendChild(entry);
    scrollToBottom();
  }

  function updateUsers(users) {
    const count = users.length;
    dom.onlineCount.textContent = count;
    dom.sidebarOnlineCount.textContent = count;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const username = users[i];
      const isSelf = username === state.currentUser;
      const node = document.createElement('div');
      node.className = `user-node ${isSelf ? 'is-self' : ''}`;
      node.innerHTML = `
        <span class="user-presence-dot"></span>
        <span class="user-node-handle">${escapeHTML(username)}${isSelf ? ' (you)' : ''}</span>
      `;
      frag.appendChild(node);
    }
    dom.usersList.replaceChildren(frag);
  }

  function renderSkeletons() {
    dom.messagesList.innerHTML = '';
    for (let i = 0; i < 4; i++) {
      const sk = document.createElement('div');
      sk.className = 'skeleton-row';
      sk.innerHTML = `
        <div class="skeleton-meta">
          <div class="skeleton-box" style="width: 20px; height: 20px;"></div>
          <div class="skeleton-box" style="width: 70px; height: 12px;"></div>
          <div class="skeleton-box" style="width: 35px; height: 10px;"></div>
        </div>
        <div class="skeleton-box" style="width: ${60 + i * 10}%; height: 14px; margin-left: 26px;"></div>
      `;
      dom.messagesList.appendChild(sk);
    }
  }

  function showError(msg) {
    dom.authError.textContent = msg;
    dom.authError.classList.remove('hidden');
  }

  function clearError() {
    dom.authError.textContent = '';
    dom.authError.classList.add('hidden');
  }

  function updateSoundUI() {
    if (state.soundEnabled) {
      dom.soundIconOn.classList.remove('hidden');
      dom.soundIconOff.classList.add('hidden');
    } else {
      dom.soundIconOn.classList.add('hidden');
      dom.soundIconOff.classList.remove('hidden');
    }
  }

  // Bind UI-only events
  dom.emojiPopover.addEventListener('click', (e) => {
    const opt = e.target.closest('.emoji-opt');
    if (!opt || !state.emojiPickerCtx) return;
    const emoji = opt.getAttribute('data-emoji');
    if (state.emojiPickerCtx.mode === 'reaction' && state.emojiPickerCtx.msgId) {
      toggleReaction(state.emojiPickerCtx.msgId, emoji);
      closeEmojiPicker();
    } else if (state.emojiPickerCtx.mode === 'composer') {
      insertEmojiAtCursor(emoji);
      closeEmojiPicker();
    }
  });

  dom.cancelReplyBtn.addEventListener('click', () => {
    clearReplyTarget();
    dom.messageInput.focus();
  });

  dom.composerEmojiBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openEmojiPicker(dom.composerEmojiBtn, 'composer');
  });

  document.addEventListener('click', (e) => {
    if (dom.emojiPopover.classList.contains('hidden')) return;
    if (
      !dom.emojiPopover.contains(e.target) &&
      !e.target.closest('.btn-add-rx') &&
      !e.target.closest('#composer-emoji-btn')
    ) {
      closeEmojiPicker();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!dom.emojiPopover.classList.contains('hidden')) {
        closeEmojiPicker();
        return;
      }
      const openModal = document.querySelector('.modal-layer:not(.hidden)');
      if (openModal) {
        openModal.classList.add('hidden');
        return;
      }
      if (state.activeReply) clearReplyTarget();
    }
  });

  dom.messagesList.addEventListener('click', (e) => {
    const rxBtn = e.target.closest('.rx-pill');
    if (rxBtn) {
      const container = rxBtn.closest('.log-reactions');
      if (!container) return;
      toggleReaction(container.getAttribute('data-msg-id'), rxBtn.getAttribute('data-emoji'));
      return;
    }

    const addRxBtn = e.target.closest('.btn-add-rx');
    if (addRxBtn) {
      e.stopPropagation();
      const container = addRxBtn.closest('.log-reactions');
      if (!container) return;
      openEmojiPicker(addRxBtn, 'reaction', container.getAttribute('data-msg-id'));
      return;
    }

    const replyBtn = e.target.closest('.btn-reply');
    if (replyBtn) {
      const row = replyBtn.closest('.log-row');
      if (!row) return;
      const id = row.getAttribute('data-id');
      const username = row.getAttribute('data-username') || '';
      const bodyEl = row.querySelector('.log-body');
      setReplyTarget({
        id: Number(id) > 0 ? Number(id) : null,
        username,
        text: bodyEl ? bodyEl.textContent : ''
      });
      return;
    }

    const replyRef = e.target.closest('.log-reply-ref');
    if (replyRef) {
      const targetId = replyRef.getAttribute('data-reply-id');
      if (!targetId) return;
      const targetRow = dom.messagesList.querySelector(
        `.log-row[data-id="${CSS.escape(targetId)}"]`
      );
      if (targetRow) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetRow.classList.remove('is-highlighted');
        void targetRow.offsetWidth;
        targetRow.classList.add('is-highlighted');
        setTimeout(() => targetRow.classList.remove('is-highlighted'), 1400);
      }
    }
  });

  dom.scrollBottomPill.addEventListener('click', () => scrollToBottom(true));
  dom.messagesContainer.addEventListener(
    'scroll',
    () => {
      if (state.unreadCount > 0 && isUserNearBottom()) {
        state.unreadCount = 0;
        dom.scrollBottomPill.classList.add('hidden');
      }
    },
    { passive: true }
  );

  dom.toggleSoundBtn.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    localStorage.setItem('orbit_chat_sound', state.soundEnabled);
    updateSoundUI();
  });
  updateSoundUI();

  // Phone / Performance Mode toggle: phone (Fast Live) -> full (High) -> off (Static)
  const MODE_ORDER = ['phone', 'full', 'off'];
  const MODE_META = {
    phone: { label: 'LITE', title: 'Mode: Fast Phone Live (click for Full)' },
    full: { label: 'FULL', title: 'Mode: Full Live (click for Static Off)' },
    off: { label: 'OFF', title: 'Mode: Static Off (click for Fast Phone Live)' }
  };

  function getActiveBgMode() {
    if (window.OrbitBlackhole && typeof window.OrbitBlackhole.getMode === 'function') {
      return window.OrbitBlackhole.getMode();
    }
    const saved = localStorage.getItem('orbit_chat_bg_mode');
    if (saved === 'phone' || saved === 'full' || saved === 'off') return saved;
    const isPhone =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      window.innerWidth <= 768;
    return isPhone ? 'phone' : 'full';
  }

  function updateModeUI(mode) {
    if (!dom.toggleModeBtn || !dom.modeLabel) return;
    const meta = MODE_META[mode] || MODE_META.phone;
    dom.modeLabel.textContent = meta.label;
    dom.toggleModeBtn.title = meta.title;
    dom.toggleModeBtn.classList.toggle('is-phone', mode === 'phone');
    dom.toggleModeBtn.classList.toggle('is-off', mode === 'off');
    document.body.classList.toggle('mobile-mode', mode === 'phone');
    document.body.classList.toggle('bg-off', mode === 'off');
  }

  if (dom.toggleModeBtn) {
    updateModeUI(getActiveBgMode());
    dom.toggleModeBtn.addEventListener('click', () => {
      const current = getActiveBgMode();
      const next = MODE_ORDER[(MODE_ORDER.indexOf(current) + 1) % MODE_ORDER.length];
      if (window.OrbitBlackhole && typeof window.OrbitBlackhole.setMode === 'function') {
        window.OrbitBlackhole.setMode(next);
      } else {
        localStorage.setItem('orbit_chat_bg_mode', next);
      }
      updateModeUI(next);
    });
  }

  dom.showKeyBtn.addEventListener('click', () => {
    dom.modalUsername.textContent = `@${state.currentUser}`;
    const hasKey = Boolean(state.currentToken);
    dom.modalKeyText.textContent = hasKey
      ? state.currentToken
      : 'Not cached in this browser. Sign out and sign in with your key.';
    dom.copyKeyBtn.disabled = !hasKey;
    dom.copyLabel.textContent = 'Copy';
    dom.copyKeyBtn.classList.remove('copied');
    dom.keyModal.classList.remove('hidden');
  });

  const closeModal = () => dom.keyModal.classList.add('hidden');
  dom.closeKeyModalBtn.addEventListener('click', closeModal);
  dom.modalBackdrop.addEventListener('click', closeModal);

  dom.copyKeyBtn.addEventListener('click', () => {
    if (!state.currentToken) return;
    const showCopied = () => {
      dom.copyLabel.textContent = 'Copied!';
      dom.copyKeyBtn.classList.add('copied');
      setTimeout(() => {
        dom.copyLabel.textContent = 'Copy';
        dom.copyKeyBtn.classList.remove('copied');
      }, 2000);
    };
    navigator.clipboard
      .writeText(state.currentToken)
      .then(showCopied)
      .catch(() => {
        const ta = document.createElement('textarea');
        ta.value = state.currentToken;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showCopied();
      });
  });

  dom.logoutBtn.addEventListener('click', () => {
    if (confirm('Switch handle? Your handle remains reserved under your private key.')) {
      state.socket?.emit('auth:logout');
      localStorage.removeItem('orbit_chat_username');
      localStorage.removeItem('orbit_chat_token');
      window.location.reload();
    }
  });

  dom.toggleUsersBtn.addEventListener('click', () => dom.sidebar.classList.toggle('open'));
  dom.closeSidebarBtn.addEventListener('click', () => dom.sidebar.classList.remove('open'));

  Object.assign(ctx, {
    clearReplyTarget,
    scrollToBottom,
    updateRowReactions,
    appendMessage,
    appendSystemNotice,
    updateUsers,
    renderSkeletons,
    showError,
    clearError
  });
})(window.OrbitChat);
