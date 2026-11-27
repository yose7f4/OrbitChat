// OrbitChat Client Logic — Taste v2
(function() {
  'use strict';

  // DOM References
  const authModal = document.getElementById('auth-modal');
  const authForm = document.getElementById('auth-form');
  const usernameInput = document.getElementById('username-input');
  const privateKeyInput = document.getElementById('private-key-input');
  const toggleKeyBtn = document.getElementById('toggle-key-btn');
  const keyInputContainer = document.getElementById('key-input-container');
  const authError = document.getElementById('auth-error');
  const claimBtn = document.getElementById('claim-btn');
  const charNum = document.getElementById('char-num');

  const app = document.getElementById('app');
  const connIndicator = document.getElementById('conn-indicator');
  const connStatus = document.getElementById('conn-status');
  const onlineCount = document.getElementById('online-count');
  const sidebarOnlineCount = document.getElementById('sidebar-online-count');
  const usersList = document.getElementById('users-list');
  const toggleUsersBtn = document.getElementById('toggle-users-btn');
  const sidebar = document.getElementById('sidebar');
  const closeSidebarBtn = document.getElementById('close-sidebar-btn');

  const messagesContainer = document.getElementById('messages-container');
  const messagesList = document.getElementById('messages-list');
  const emptyState = document.getElementById('empty-state');
  const scrollBottomPill = document.getElementById('scroll-bottom-pill');

  const chatForm = document.getElementById('chat-form');
  const messageInput = document.getElementById('message-input');
  const composerEmojiBtn = document.getElementById('composer-emoji-btn');
  const emojiPopover = document.getElementById('emoji-picker-popover');
  const replyPreviewBar = document.getElementById('reply-preview-bar');
  const replyPreviewUser = document.getElementById('reply-preview-user');
  const replyPreviewText = document.getElementById('reply-preview-text');
  const cancelReplyBtn = document.getElementById('cancel-reply-btn');
  const currentUsernameBadge = document.getElementById('current-username-badge');
  const typingIndicator = document.getElementById('typing-indicator');
  const typingText = document.getElementById('typing-text');

  const showKeyBtn = document.getElementById('show-key-btn');
  const keyModal = document.getElementById('key-modal');
  const modalBackdrop = document.getElementById('modal-backdrop');
  const modalUsername = document.getElementById('modal-username');
  const modalKeyText = document.getElementById('modal-key-text');
  const copyKeyBtn = document.getElementById('copy-key-btn');
  const copyLabel = document.getElementById('copy-label');
  const closeKeyModalBtn = document.getElementById('close-key-modal-btn');
  const logoutBtn = document.getElementById('logout-btn');

  const toggleSoundBtn = document.getElementById('toggle-sound-btn');
  const soundIconOn = document.getElementById('sound-icon-on');
  const soundIconOff = document.getElementById('sound-icon-off');

  // Application State
  let socket = null;
  let currentUser = localStorage.getItem('orbit_chat_username') || '';
  let currentToken = localStorage.getItem('orbit_chat_token') || '';
  let soundEnabled = localStorage.getItem('orbit_chat_sound') !== 'false';
  let isCurrentlyTyping = false;
  let typingTimeout = null;
  const activeTypers = new Set();

  let unreadCount = 0;
  let lastMessageSender = null;
  let lastMessageTime = 0;
  let lastMessageDateStr = '';
  let clientMsgSeq = 0;
  let lastMsgValueLen = 0;
  let sharedAudioCtx = null;

  // Local reaction storage: messageId -> Record<emoji, string[]>
  const reactionMap = new Map();
  // Optimistic pending messages: clientMsgId -> row Element
  const pendingRows = new Map();
  // Active reply state: { id, username, text } | null
  let activeReply = null;
  // Active emoji picker context: { mode: 'reaction' | 'composer', msgId?: string, anchor: HTMLElement } | null
  let emojiPickerCtx = null;

  const PRESET_REACTIONS = ['👍', '⚡'];
  const EMOJI_PALETTE = [
    '👍', '⚡', '❤️', '🔥', '👀', '😂',
    '🎉', '🚀', '💯', '👏', '🤔', '😎',
    '💀', '✨', '🙏', '✅', '🫡', '🫶'
  ];

  // Populate shared emoji picker once
  emojiPopover.innerHTML = EMOJI_PALETTE
    .map((em) => `<button type="button" class="emoji-opt" data-emoji="${em}" title="${em}">${em}</button>`)
    .join('');

  function openEmojiPicker(anchorEl, mode, msgId = null) {
    if (emojiPickerCtx && emojiPickerCtx.anchor === anchorEl && !emojiPopover.classList.contains('hidden')) {
      closeEmojiPicker();
      return;
    }
    emojiPickerCtx = { anchor: anchorEl, mode, msgId };
    emojiPopover.classList.remove('hidden');

    const rect = anchorEl.getBoundingClientRect();
    const popRect = emojiPopover.getBoundingClientRect();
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

    emojiPopover.style.left = `${Math.round(left)}px`;
    emojiPopover.style.top = `${Math.round(top)}px`;
  }

  function closeEmojiPicker() {
    emojiPopover.classList.add('hidden');
    emojiPickerCtx = null;
  }

  emojiPopover.addEventListener('click', (e) => {
    const opt = e.target.closest('.emoji-opt');
    if (!opt || !emojiPickerCtx) return;
    const emoji = opt.getAttribute('data-emoji');
    if (emojiPickerCtx.mode === 'reaction' && emojiPickerCtx.msgId) {
      toggleReaction(emojiPickerCtx.msgId, emoji);
      closeEmojiPicker();
    } else if (emojiPickerCtx.mode === 'composer') {
      insertEmojiAtCursor(emoji);
      closeEmojiPicker();
    }
  });

  function insertEmojiAtCursor(emoji) {
    const start = messageInput.selectionStart ?? messageInput.value.length;
    const end = messageInput.selectionEnd ?? messageInput.value.length;
    const val = messageInput.value;
    if (val.length - (end - start) + emoji.length > 1000) return;
    messageInput.value = val.slice(0, start) + emoji + val.slice(end);
    const nextPos = start + emoji.length;
    messageInput.focus();
    messageInput.setSelectionRange(nextPos, nextPos);
    messageInput.dispatchEvent(new Event('input'));
  }

  function setReplyTarget(replyObj) {
    activeReply = {
      id: replyObj.id,
      username: replyObj.username,
      text: replyObj.text.slice(0, 200)
    };
    replyPreviewUser.textContent = `@${activeReply.username}`;
    replyPreviewText.textContent = activeReply.text;
    replyPreviewBar.classList.remove('hidden');
    messageInput.focus();
  }

  function clearReplyTarget() {
    activeReply = null;
    replyPreviewBar.classList.add('hidden');
    replyPreviewUser.textContent = '@user';
    replyPreviewText.textContent = '';
  }

  cancelReplyBtn.addEventListener('click', () => {
    clearReplyTarget();
    messageInput.focus();
  });

  composerEmojiBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openEmojiPicker(composerEmojiBtn, 'composer');
  });

  document.addEventListener('click', (e) => {
    if (emojiPopover.classList.contains('hidden')) return;
    if (!emojiPopover.contains(e.target) && !e.target.closest('.btn-add-rx') && !e.target.closest('#composer-emoji-btn')) {
      closeEmojiPicker();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!emojiPopover.classList.contains('hidden')) {
        closeEmojiPicker();
        return;
      }
      if (activeReply) {
        clearReplyTarget();
      }
    }
  });

  // Subtle, desaturated border/tint variation for square monogram tiles (NO rainbow)
  const TILE_TINTS = [
    { bg: '#17171A', border: 'rgba(255,255,255,0.12)', text: '#EDEDEF' },
    { bg: '#15171C', border: 'rgba(154,163,178,0.22)', text: '#D8DEE9' },
    { bg: '#171A18', border: 'rgba(163,184,166,0.22)', text: '#D6E2D8' },
    { bg: '#1A1816', border: 'rgba(184,170,154,0.22)', text: '#E2DBD6' },
    { bg: '#191619', border: 'rgba(180,160,180,0.22)', text: '#DFD5DF' }
  ];

  function getMonogramStyle(str) {
    if (!str) return TILE_TINTS[0];
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    return TILE_TINTS[Math.abs(hash) % TILE_TINTS.length];
  }

  function getFirstChar(str) {
    if (!str) return '?';
    return Array.from(str.trim())[0] || '?';
  }

  function formatTime(timestamp) {
    const d = new Date(timestamp);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function formatDateHeader(timestamp) {
    const d = new Date(timestamp);
    return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  }

  // Synthesized audio chime (Web Audio API) — reuses a single AudioContext
  function playBeep() {
    if (!soundEnabled) return;
    try {
      if (!sharedAudioCtx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        sharedAudioCtx = new AudioCtx();
      }
      if (sharedAudioCtx.state === 'suspended') {
        sharedAudioCtx.resume();
      }
      const now = sharedAudioCtx.currentTime;
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } catch (e) {
      // Audio context may require prior user interaction
    }
  }

  const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escapeHTML(str) {
    return String(str).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
  }

  function isUserNearBottom() {
    const threshold = 90;
    const pos = messagesContainer.scrollTop + messagesContainer.clientHeight;
    return (messagesContainer.scrollHeight - pos) <= threshold;
  }

  function scrollToBottom(force = false) {
    if (force || isUserNearBottom()) {
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
      unreadCount = 0;
      scrollBottomPill.classList.add('hidden');
    } else {
      unreadCount++;
      scrollBottomPill.querySelector('span').textContent = `${unreadCount} new message${unreadCount > 1 ? 's' : ''}`;
      scrollBottomPill.classList.remove('hidden');
    }
  }

  // Show date divider if calendar day changes
  function checkDateDivider(timestamp, target = messagesList) {
    const dateStr = formatDateHeader(timestamp);
    if (dateStr !== lastMessageDateStr) {
      lastMessageDateStr = dateStr;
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

    const pills = emojis.map((em) => {
      const users = Array.isArray(reactionsObj[em]) ? reactionsObj[em] : [];
      const count = users.length;
      const hasReacted = currentUser && users.includes(currentUser);
      const safeEm = escapeHTML(em);
      const title = count > 0 ? `${safeEm} ${escapeHTML(users.join(', '))}` : `React ${safeEm}`;
      return `<button type="button" class="rx-pill${hasReacted ? ' reacted' : ''}" data-emoji="${safeEm}" title="${title}">${safeEm} <span class="rx-count">${count}</span></button>`;
    }).join('');

    return `${pills}<button type="button" class="btn-add-rx font-mono" title="Add reaction">+</button>`;
  }

  function updateRowReactions(msgId, reactionsObj) {
    const key = String(msgId);
    reactionMap.set(key, reactionsObj || {});
    const container = messagesList.querySelector(`.log-reactions[data-msg-id="${CSS.escape(key)}"]`);
    if (container) {
      container.innerHTML = buildReactionsHTML(reactionsObj);
    }
  }

  // Render a chat message log entry
  function appendMessage(msg, isOwn = false, target = messagesList, animate = true) {
    if (target === messagesList) {
      emptyState.classList.add('hidden');
    }
    checkDateDivider(msg.timestamp, target);

    const now = msg.timestamp;
    const hasReply = !!(msg.replyTo && (msg.replyTo.username || msg.replyTo.text));
    const isConsecutive = !hasReply && (lastMessageSender === msg.username) && (now - lastMessageTime < 120000); // 2 minutes
    lastMessageSender = msg.username;
    lastMessageTime = now;

    const row = document.createElement('div');
    row.className = `log-row${isOwn ? ' is-own' : ''}${isConsecutive ? ' group-cont' : ' group-start'}${animate ? ' is-live' : ''}`;
    const msgId = String(msg.id || ('temp_' + (++clientMsgSeq)));
    const timeStr = formatTime(now);
    row.setAttribute('data-id', msgId);
    row.setAttribute('data-time', timeStr);
    row.setAttribute('data-username', msg.username);

    const tileStyle = getMonogramStyle(msg.username);
    const initial = escapeHTML(getFirstChar(msg.username));
    const safeUser = escapeHTML(msg.username);
    const safeText = escapeHTML(msg.text);
    const reactionsObj = msg.reactions || {};
    reactionMap.set(msgId, reactionsObj);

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
    if (target === messagesList) {
      scrollToBottom(isOwn);
    }
    return row;
  }

  // Event delegation for reactions, replies, and jump-to-reply
  messagesList.addEventListener('click', (e) => {
    const rxBtn = e.target.closest('.rx-pill');
    if (rxBtn) {
      const container = rxBtn.closest('.log-reactions');
      if (!container) return;
      const msgId = container.getAttribute('data-msg-id');
      const emoji = rxBtn.getAttribute('data-emoji');
      toggleReaction(msgId, emoji);
      return;
    }

    const addRxBtn = e.target.closest('.btn-add-rx');
    if (addRxBtn) {
      e.stopPropagation();
      const container = addRxBtn.closest('.log-reactions');
      if (!container) return;
      const msgId = container.getAttribute('data-msg-id');
      openEmojiPicker(addRxBtn, 'reaction', msgId);
      return;
    }

    const replyBtn = e.target.closest('.btn-reply');
    if (replyBtn) {
      const row = replyBtn.closest('.log-row');
      if (!row) return;
      const id = row.getAttribute('data-id');
      const username = row.getAttribute('data-username') || '';
      const bodyEl = row.querySelector('.log-body');
      const text = bodyEl ? bodyEl.textContent : '';
      setReplyTarget({ id: Number(id) > 0 ? Number(id) : null, username, text });
      return;
    }

    const replyRef = e.target.closest('.log-reply-ref');
    if (replyRef) {
      const targetId = replyRef.getAttribute('data-reply-id');
      if (!targetId) return;
      const targetRow = messagesList.querySelector(`.log-row[data-id="${CSS.escape(targetId)}"]`);
      if (targetRow) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetRow.classList.remove('is-highlighted');
        void targetRow.offsetWidth;
        targetRow.classList.add('is-highlighted');
        setTimeout(() => targetRow.classList.remove('is-highlighted'), 1400);
      }
    }
  });

  function toggleReaction(msgId, emoji) {
    if (!currentUser || !emoji) return;
    const key = String(msgId);
    const currentObj = reactionMap.get(key) || {};
    const nextObj = {};
    for (const [em, users] of Object.entries(currentObj)) {
      nextObj[em] = Array.isArray(users) ? [...users] : [];
    }
    const list = nextObj[emoji] || [];
    const idx = list.indexOf(currentUser);
    if (idx >= 0) {
      list.splice(idx, 1);
      if (list.length === 0) delete nextObj[emoji];
      else nextObj[emoji] = list;
    } else {
      list.push(currentUser);
      nextObj[emoji] = list;
    }

    // Optimistic UI update immediately
    updateRowReactions(key, nextObj);

    const numId = Number(msgId);
    if (socket && Number.isInteger(numId) && numId > 0) {
      socket.emit('reaction:toggle', { messageId: numId, emoji });
    }
  }

  // Render system log notices
  function appendSystemNotice(text) {
    const entry = document.createElement('div');
    entry.className = 'log-system-entry font-mono';
    entry.innerHTML = `<span class="sys-bullet">■</span><span>${escapeHTML(text)}</span>`;
    messagesList.appendChild(entry);
    scrollToBottom();
  }

  // Update active users in header and sidebar (batched via DocumentFragment)
  function updateUsers(users) {
    const count = users.length;
    onlineCount.textContent = count;
    sidebarOnlineCount.textContent = count;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const username = users[i];
      const isSelf = username === currentUser;
      const node = document.createElement('div');
      node.className = `user-node ${isSelf ? 'is-self' : ''}`;
      node.innerHTML = `
        <span class="user-presence-dot"></span>
        <span class="user-node-handle">${escapeHTML(username)}${isSelf ? ' (you)' : ''}</span>
      `;
      frag.appendChild(node);
    }
    usersList.replaceChildren(frag);
  }

  // Show temporary skeleton rows while loading initial history
  function renderSkeletons() {
    messagesList.innerHTML = '';
    for (let i = 0; i < 4; i++) {
      const sk = document.createElement('div');
      sk.className = 'skeleton-row';
      sk.innerHTML = `
        <div class="skeleton-meta">
          <div class="skeleton-box" style="width: 20px; height: 20px;"></div>
          <div class="skeleton-box" style="width: 70px; height: 12px;"></div>
          <div class="skeleton-box" style="width: 35px; height: 10px;"></div>
        </div>
        <div class="skeleton-box" style="width: ${60 + (i * 10)}%; height: 14px; margin-left: 26px;"></div>
      `;
      messagesList.appendChild(sk);
    }
  }

  // Initialize Socket.io connection
  function initSocket(username, token, isFormSubmit = false) {
    if (socket) {
      socket.disconnect();
    }

    if (authModal.classList.contains('hidden')) {
      renderSkeletons();
    }
    socket = io({
      transports: ['websocket', 'polling'],
      tryAllTransports: true
    });

    socket.on('connect', () => {
      connIndicator.className = 'status-indicator live';
      connStatus.textContent = 'CONNECTED';
      socket.emit('auth:login', { username, token });
    });

    socket.on('connect_error', () => {
      if (isFormSubmit && !authModal.classList.contains('hidden')) {
        claimBtn.disabled = false;
        claimBtn.querySelector('span').textContent = 'Join';
        showError('Connection error. Server may be starting.');
        socket.disconnect();
      }
    });

    socket.on('auth:success', (data) => {
      isFormSubmit = false;
      claimBtn.disabled = false;
      claimBtn.querySelector('span').textContent = 'Join';

      currentUser = data.username;
      currentToken = data.token;
      localStorage.setItem('orbit_chat_username', currentUser);
      localStorage.setItem('orbit_chat_token', currentToken);

      currentUsernameBadge.textContent = `@${currentUser}`;

      // Switch views
      authModal.classList.add('hidden');
      app.classList.remove('hidden');

      // Populate recent messages in a single DocumentFragment (zero layout thrashing)
      pendingRows.clear();
      reactionMap.clear();
      lastMessageSender = null;
      lastMessageTime = 0;
      lastMessageDateStr = '';

      if (data.recentMessages && data.recentMessages.length > 0) {
        const frag = document.createDocumentFragment();
        const msgs = data.recentMessages;
        for (let i = 0; i < msgs.length; i++) {
          const msg = msgs[i];
          appendMessage(msg, msg.username === currentUser, frag, false);
        }
        messagesList.replaceChildren(frag);
        emptyState.classList.add('hidden');
      } else {
        messagesList.replaceChildren();
        emptyState.classList.remove('hidden');
      }

      if (data.onlineUsers) {
        updateUsers(data.onlineUsers);
      }

      scrollToBottom(true);
      messageInput.focus();
    });

    socket.on('auth:error', (data) => {
      claimBtn.disabled = false;
      claimBtn.querySelector('span').textContent = 'Join';
      const errMsg = data.error || 'Authentication rejected.';
      showError(errMsg);
      if (errMsg.toLowerCase().includes('private key')) {
        keyInputContainer.classList.remove('collapsed');
        privateKeyInput.focus();
      }
      authModal.classList.remove('hidden');
      app.classList.add('hidden');
      if (isFormSubmit) {
        isFormSubmit = false;
        socket.disconnect();
      }
    });

    socket.on('chat:message', (msg) => {
      if (msg.clientMsgId && pendingRows.has(msg.clientMsgId)) {
        const pendingRow = pendingRows.get(msg.clientMsgId);
        pendingRows.delete(msg.clientMsgId);
        const realId = String(msg.id);
        const timeStr = formatTime(msg.timestamp);
        pendingRow.setAttribute('data-id', realId);
        pendingRow.setAttribute('data-time', timeStr);
        const tsEl = pendingRow.querySelector('.log-timestamp');
        if (tsEl) tsEl.textContent = timeStr;
        const rxEl = pendingRow.querySelector('.log-reactions');
        if (rxEl) rxEl.setAttribute('data-msg-id', realId);
        if (reactionMap.has(msg.clientMsgId)) {
          const pendingRx = reactionMap.get(msg.clientMsgId);
          reactionMap.delete(msg.clientMsgId);
          reactionMap.set(realId, pendingRx);
        }
        return;
      }

      const isOwn = msg.username === currentUser;
      appendMessage(msg, isOwn, messagesList, true);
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
      if (data.username === currentUser) return;

      if (data.isTyping) {
        activeTypers.add(data.username);
      } else {
        activeTypers.delete(data.username);
      }

      if (activeTypers.size > 0) {
        const names = Array.from(activeTypers);
        if (names.length === 1) {
          typingText.textContent = `${names[0]} is typing`;
        } else if (names.length === 2) {
          typingText.textContent = `${names[0]} and ${names[1]} are typing`;
        } else {
          typingText.textContent = `multiple users are typing`;
        }
        typingIndicator.classList.remove('hidden');
      } else {
        typingIndicator.classList.add('hidden');
      }
    });

    socket.on('disconnect', () => {
      connIndicator.className = 'status-indicator offline';
      connStatus.textContent = 'OFFLINE';
    });
  }

  function showError(msg) {
    authError.textContent = msg;
    authError.classList.remove('hidden');
  }

  function clearError() {
    authError.textContent = '';
    authError.classList.add('hidden');
  }

  // Form & Input listeners
  usernameInput.addEventListener('input', () => {
    charNum.textContent = usernameInput.value.length;
    clearError();
  });

  toggleKeyBtn.addEventListener('click', () => {
    keyInputContainer.classList.toggle('collapsed');
    if (!keyInputContainer.classList.contains('collapsed')) {
      privateKeyInput.focus();
    }
  });

  authForm.addEventListener('submit', () => {
    clearError();
    const handle = usernameInput.value.trim();
    const key = privateKeyInput.value.trim();

    if (!handle) {
      showError('Handle is required.');
      return;
    }

    if (handle.length > 20) {
      showError('Handle must be 20 characters or fewer.');
      return;
    }

    claimBtn.disabled = true;
    claimBtn.querySelector('span').textContent = 'Connecting...';

    // Authenticate directly over Socket.io (avoids redundant REST + DB roundtrip)
    initSocket(handle, key || null, true);
  });

  // Auto-grow textarea & Enter-to-send
  messageInput.addEventListener('input', () => {
    const val = messageInput.value;
    const len = val.length;
    if (len === 0) {
      if (messageInput.style.height && messageInput.style.height !== 'auto') {
        messageInput.style.height = 'auto';
      }
    } else if (len < lastMsgValueLen || val.indexOf('\n') !== -1 || messageInput.scrollHeight > messageInput.clientHeight) {
      messageInput.style.height = 'auto';
      messageInput.style.height = Math.min(messageInput.scrollHeight, 130) + 'px';
    }
    lastMsgValueLen = len;

    // Broadcast typing state
    if (!socket) return;
    if (!isCurrentlyTyping && val.trim().length > 0) {
      isCurrentlyTyping = true;
      socket.emit('typing:start');
    }

    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      if (isCurrentlyTyping) {
        isCurrentlyTyping = false;
        socket.emit('typing:stop');
      }
    }, 1500);
  });

  messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      chatForm.dispatchEvent(new Event('submit'));
    }
  });

  chatForm.addEventListener('submit', () => {
    const text = messageInput.value.trim();
    if (!text || !socket) return;

    const replyPayload = activeReply ? { ...activeReply } : null;
    const clientMsgId = 'c_' + (++clientMsgSeq);
    const optimisticMsg = {
      id: clientMsgId,
      username: currentUser,
      text,
      timestamp: Date.now(),
      replyTo: replyPayload,
      reactions: {}
    };
    const row = appendMessage(optimisticMsg, true, messagesList, true);
    pendingRows.set(clientMsgId, row);

    socket.emit('chat:send', { text, clientMsgId, replyTo: replyPayload });
    if (activeReply) clearReplyTarget();
    messageInput.value = '';
    lastMsgValueLen = 0;
    if (messageInput.style.height && messageInput.style.height !== 'auto') {
      messageInput.style.height = 'auto';
    }

    if (isCurrentlyTyping) {
      isCurrentlyTyping = false;
      clearTimeout(typingTimeout);
      socket.emit('typing:stop');
    }

    messageInput.focus();
  });

  // Scroll bottom pill click
  scrollBottomPill.addEventListener('click', () => {
    scrollToBottom(true);
  });

  messagesContainer.addEventListener('scroll', () => {
    if (unreadCount > 0 && isUserNearBottom()) {
      unreadCount = 0;
      scrollBottomPill.classList.add('hidden');
    }
  }, { passive: true });

  // Audio Toggle
  toggleSoundBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    localStorage.setItem('orbit_chat_sound', soundEnabled);
    updateSoundUI();
  });

  function updateSoundUI() {
    if (soundEnabled) {
      soundIconOn.classList.remove('hidden');
      soundIconOff.classList.add('hidden');
    } else {
      soundIconOn.classList.add('hidden');
      soundIconOff.classList.remove('hidden');
    }
  }
  updateSoundUI();

  // Modal: Private Key Popover
  showKeyBtn.addEventListener('click', () => {
    modalUsername.textContent = `@${currentUser}`;
    modalKeyText.textContent = currentToken;
    copyLabel.textContent = 'Copy';
    copyKeyBtn.classList.remove('copied');
    keyModal.classList.remove('hidden');
  });

  function closeModal() {
    keyModal.classList.add('hidden');
  }

  closeKeyModalBtn.addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', closeModal);

  copyKeyBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(currentToken)
      .then(() => {
        copyLabel.textContent = 'Copied!';
        copyKeyBtn.classList.add('copied');
        setTimeout(() => {
          copyLabel.textContent = 'Copy';
          copyKeyBtn.classList.remove('copied');
        }, 2000);
      })
      .catch(() => {
        // Fallback copy
        const ta = document.createElement('textarea');
        ta.value = currentToken;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        copyLabel.textContent = 'Copied!';
        copyKeyBtn.classList.add('copied');
        setTimeout(() => {
          copyLabel.textContent = 'Copy';
          copyKeyBtn.classList.remove('copied');
        }, 2000);
      });
  });

  // Switch Identity / Release
  logoutBtn.addEventListener('click', () => {
    if (confirm('Switch handle? Your handle remains reserved under your private key.')) {
      localStorage.removeItem('orbit_chat_username');
      localStorage.removeItem('orbit_chat_token');
      window.location.reload();
    }
  });

  // Mobile drawer toggle
  toggleUsersBtn.addEventListener('click', () => {
    sidebar.classList.toggle('open');
  });

  closeSidebarBtn.addEventListener('click', () => {
    sidebar.classList.remove('open');
  });

  // Auto-authenticate if credentials already present in browser
  if (currentUser && currentToken) {
    usernameInput.value = currentUser;
    charNum.textContent = currentUser.length;
    initSocket(currentUser, currentToken);
  }
})();
