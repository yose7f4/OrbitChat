// OrbitChat Client — Shared State, DOM References, & Pure Helpers
window.OrbitChat = (function () {
  'use strict';

  const dom = {
    authModal: document.getElementById('auth-modal'),
    authForm: document.getElementById('auth-form'),
    usernameInput: document.getElementById('username-input'),
    privateKeyInput: document.getElementById('private-key-input'),
    toggleKeyBtn: document.getElementById('toggle-key-btn'),
    keyInputContainer: document.getElementById('key-input-container'),
    authError: document.getElementById('auth-error'),
    claimBtn: document.getElementById('claim-btn'),
    charNum: document.getElementById('char-num'),

    app: document.getElementById('app'),
    connIndicator: document.getElementById('conn-indicator'),
    connStatus: document.getElementById('conn-status'),
    onlineCount: document.getElementById('online-count'),
    sidebarOnlineCount: document.getElementById('sidebar-online-count'),
    usersList: document.getElementById('users-list'),
    toggleUsersBtn: document.getElementById('toggle-users-btn'),
    sidebar: document.getElementById('sidebar'),
    closeSidebarBtn: document.getElementById('close-sidebar-btn'),

    messagesContainer: document.getElementById('messages-container'),
    messagesList: document.getElementById('messages-list'),
    emptyState: document.getElementById('empty-state'),
    scrollBottomPill: document.getElementById('scroll-bottom-pill'),

    chatForm: document.getElementById('chat-form'),
    messageInput: document.getElementById('message-input'),
    composerEmojiBtn: document.getElementById('composer-emoji-btn'),
    emojiPopover: document.getElementById('emoji-picker-popover'),
    replyPreviewBar: document.getElementById('reply-preview-bar'),
    replyPreviewUser: document.getElementById('reply-preview-user'),
    replyPreviewText: document.getElementById('reply-preview-text'),
    cancelReplyBtn: document.getElementById('cancel-reply-btn'),
    currentUsernameBadge: document.getElementById('current-username-badge'),
    typingIndicator: document.getElementById('typing-indicator'),
    typingText: document.getElementById('typing-text'),

    showKeyBtn: document.getElementById('show-key-btn'),
    keyModal: document.getElementById('key-modal'),
    modalBackdrop: document.getElementById('modal-backdrop'),
    modalUsername: document.getElementById('modal-username'),
    modalKeyText: document.getElementById('modal-key-text'),
    copyKeyBtn: document.getElementById('copy-key-btn'),
    copyLabel: document.getElementById('copy-label'),
    closeKeyModalBtn: document.getElementById('close-key-modal-btn'),
    logoutBtn: document.getElementById('logout-btn'),

    toggleSoundBtn: document.getElementById('toggle-sound-btn'),
    soundIconOn: document.getElementById('sound-icon-on'),
    soundIconOff: document.getElementById('sound-icon-off'),
    toggleModeBtn: document.getElementById('toggle-mode-btn'),
    modeLabel: document.getElementById('mode-label')
  };

  const state = {
    socket: null,
    currentUser: localStorage.getItem('orbit_chat_username') || '',
    currentToken: localStorage.getItem('orbit_chat_token') || '',
    soundEnabled: localStorage.getItem('orbit_chat_sound') !== 'false',
    isCurrentlyTyping: false,
    typingTimeout: null,
    activeTypers: new Set(),
    unreadCount: 0,
    lastMessageSender: null,
    lastMessageTime: 0,
    lastMessageDateStr: '',
    clientMsgSeq: 0,
    lastMsgValueLen: 0,
    sharedAudioCtx: null,
    reactionMap: new Map(),
    pendingRows: new Map(),
    activeReply: null,
    emojiPickerCtx: null,
    isVerified: false,
    rooms: [],
    activeRoomId: null,
    activeRoom: null,
    activeRoomMembers: [],
    activeRoomInvites: [],
    globalMessages: [],
    globalOnlineUsers: [],
    pendingInviteCode: ''
  };

  const PRESET_REACTIONS = ['👍', '⚡'];
  const EMOJI_PALETTE = [
    '👍',
    '⚡',
    '❤️',
    '🔥',
    '👀',
    '😂',
    '🎉',
    '🚀',
    '💯',
    '👏',
    '🤔',
    '😎',
    '💀',
    '✨',
    '🙏',
    '✅',
    '🫡',
    '🫶'
  ];

  // Subtle, desaturated border/tint variation for square monogram tiles (NO rainbow)
  const TILE_TINTS = [
    { bg: '#17171A', border: 'rgba(255,255,255,0.12)', text: '#EDEDEF' },
    { bg: '#15171C', border: 'rgba(154,163,178,0.22)', text: '#D8DEE9' },
    { bg: '#171A18', border: 'rgba(163,184,166,0.22)', text: '#D6E2D8' },
    { bg: '#1A1816', border: 'rgba(184,170,154,0.22)', text: '#E2DBD6' },
    { bg: '#191619', border: 'rgba(180,160,180,0.22)', text: '#DFD5DF' }
  ];

  const HTML_ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };

  function escapeHTML(str) {
    return String(str).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
  }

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
    if (!state.soundEnabled) return;
    try {
      if (!state.sharedAudioCtx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        state.sharedAudioCtx = new AudioCtx();
      }
      if (state.sharedAudioCtx.state === 'suspended') {
        state.sharedAudioCtx.resume();
      }
      const now = state.sharedAudioCtx.currentTime;
      const osc = state.sharedAudioCtx.createOscillator();
      const gain = state.sharedAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain);
      gain.connect(state.sharedAudioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } catch {
      // Audio context may require prior user interaction
    }
  }

  return {
    dom,
    state,
    PRESET_REACTIONS,
    EMOJI_PALETTE,
    escapeHTML,
    getMonogramStyle,
    getFirstChar,
    formatTime,
    formatDateHeader,
    playBeep
  };
})();
