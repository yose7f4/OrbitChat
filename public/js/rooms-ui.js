// OrbitChat Client — Private Rooms UI, Channel Bar, Settings & Confirmation Dialogs
(function (ctx) {
  'use strict';

  const { state, escapeHTML, appendMessage, updateUsers, scrollToBottom } = ctx;

  const rdom = {
    channelTabs: document.getElementById('channel-tabs'),
    tabGlobal: document.getElementById('tab-global'),
    roomTabsList: document.getElementById('room-tabs-list'),
    openJoinBtn: document.getElementById('open-join-room-btn'),
    openCreateBtn: document.getElementById('open-create-room-btn'),

    roomBanner: document.getElementById('room-banner'),
    roomBannerName: document.getElementById('room-banner-name'),
    roomBannerCount: document.getElementById('room-banner-count'),
    roomSettingsBtn: document.getElementById('room-settings-btn'),
    roomLeaveBtn: document.getElementById('room-leave-btn'),
    sidebarTitle: document.querySelector('.sidebar-title'),
    historyStartText: document.querySelector('#history-start p'),

    createModal: document.getElementById('create-room-modal'),
    createForm: document.getElementById('create-room-form'),
    roomNameInput: document.getElementById('room-name-input'),
    roomCapacityInput: document.getElementById('room-capacity-input'),
    roomAutoInvite: document.getElementById('room-auto-invite'),
    createError: document.getElementById('create-room-error'),

    unavailableModal: document.getElementById('room-unavailable-modal'),
    unavailableText: document.getElementById('room-unavailable-text'),

    joinModal: document.getElementById('join-room-modal'),
    joinForm: document.getElementById('join-room-form'),
    inviteCodeInput: document.getElementById('invite-code-input'),
    joinError: document.getElementById('join-room-error'),

    settingsModal: document.getElementById('room-settings-modal'),
    settingsRoomMeta: document.getElementById('settings-room-meta'),
    updateRoomForm: document.getElementById('update-room-form'),
    settingsRoomName: document.getElementById('settings-room-name'),
    settingsRoomCap: document.getElementById('settings-room-capacity'),
    settingsError: document.getElementById('settings-error'),
    genInviteBtn: document.getElementById('generate-invite-btn'),
    revokeAllBtn: document.getElementById('revoke-all-invites-btn'),
    genInviteBox: document.getElementById('generated-invite-box'),
    genInviteLink: document.getElementById('generated-invite-link'),
    genInviteNote: document.getElementById('generated-invite-note'),
    copyInviteBtn: document.getElementById('copy-invite-btn'),
    activeInvitesList: document.getElementById('active-invites-list'),
    settingsMembersList: document.getElementById('settings-members-list'),
    deleteRoomBtn: document.getElementById('delete-room-btn'),

    confirmModal: document.getElementById('confirm-modal'),
    confirmTitle: document.getElementById('confirm-modal-title'),
    confirmMessage: document.getElementById('confirm-modal-message'),
    confirmCancelBtn: document.getElementById('confirm-cancel-btn'),
    confirmAcceptBtn: document.getElementById('confirm-accept-btn'),

    toast: document.getElementById('app-toast')
  };

  let toastTimer = null;
  let confirmCallback = null;

  function showToast(msg, isError = false) {
    if (!rdom.toast) return;
    rdom.toast.textContent = msg;
    rdom.toast.classList.toggle('is-error', isError);
    rdom.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => rdom.toast.classList.add('hidden'), 3200);
  }

  function openModalEl(el) {
    if (el) el.classList.remove('hidden');
  }

  function closeModalEl(el) {
    if (el) el.classList.add('hidden');
  }

  function showInlineError(el, msg) {
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
  }

  function openConfirm({ title, message, confirmLabel = 'Confirm', onConfirm }) {
    rdom.confirmTitle.textContent = title;
    rdom.confirmMessage.textContent = message;
    rdom.confirmAcceptBtn.textContent = confirmLabel;
    confirmCallback = onConfirm;
    openModalEl(rdom.confirmModal);
  }

  function closeConfirm() {
    confirmCallback = null;
    closeModalEl(rdom.confirmModal);
  }

  function extractInviteCode(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    try {
      if (trimmed.includes('://') || trimmed.includes('invite=')) {
        const url = new URL(trimmed, window.location.origin);
        const param = url.searchParams.get('invite');
        if (param) return param.trim();
      }
    } catch {
      // Fallback to raw trimmed string
    }
    return trimmed;
  }

  function buildInviteUrl(code) {
    return `${window.location.origin}/?invite=${encodeURIComponent(code)}`;
  }

  function copyText(text, btnEl, defaultLabel) {
    const done = () => {
      if (!btnEl) return;
      btnEl.textContent = 'Copied!';
      btnEl.classList.add('copied');
      setTimeout(() => {
        btnEl.textContent = defaultLabel;
        btnEl.classList.remove('copied');
      }, 1800);
    };
    navigator.clipboard
      .writeText(text)
      .then(done)
      .catch(() => {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        done();
      });
  }

  function renderChannelBar() {
    rdom.tabGlobal.classList.toggle('is-active', !state.activeRoomId);
    const frag = document.createDocumentFragment();
    for (const room of state.rooms) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `channel-tab${state.activeRoomId === room.id ? ' is-active' : ''}`;
      btn.setAttribute('data-room-id', room.id);
      btn.innerHTML = `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2"/></svg><span class="channel-tab-name">${escapeHTML(room.name)}</span><span class="channel-tab-count">${room.memberCount}/${room.maxCapacity}</span>`;
      frag.appendChild(btn);
    }
    rdom.roomTabsList.replaceChildren(frag);
  }

  function renderMessagesList(messages) {
    state.pendingRows.clear();
    state.reactionMap.clear();
    state.lastMessageSender = null;
    state.lastMessageTime = 0;
    state.lastMessageDateStr = '';
    if (messages && messages.length > 0) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < messages.length; i++) {
        appendMessage(messages[i], messages[i].username === state.currentUser, frag, false);
      }
      ctx.dom.messagesList.replaceChildren(frag);
      ctx.dom.emptyState.classList.add('hidden');
    } else {
      ctx.dom.messagesList.replaceChildren();
      ctx.dom.emptyState.classList.remove('hidden');
    }
    scrollToBottom(true);
  }

  function renderRoomMembersSidebar() {
    const room = state.activeRoom;
    if (!room) {
      if (rdom.sidebarTitle) {
        rdom.sidebarTitle.innerHTML = `ONLINE (<span id="sidebar-online-count">${state.globalOnlineUsers.length}</span>)`;
        ctx.dom.sidebarOnlineCount = document.getElementById('sidebar-online-count');
      }
      updateUsers(state.globalOnlineUsers);
      return;
    }

    const members = state.activeRoomMembers || [];
    const onlineCount = members.filter((m) => m.online).length;
    ctx.dom.onlineCount.textContent = onlineCount;
    if (rdom.sidebarTitle) {
      rdom.sidebarTitle.textContent = `MEMBERS (${members.length}/${room.maxCapacity})`;
    }

    const isOwner = room.role === 'owner';
    const frag = document.createDocumentFragment();
    for (const m of members) {
      const isSelf = m.username === state.currentUser;
      const node = document.createElement('div');
      node.className = `user-node${isSelf ? ' is-self' : ''}${m.online ? '' : ' is-offline'}`;
      const ownerTag = m.role === 'owner' ? '<span class="member-badge">OWNER</span>' : '';
      const kickBtn =
        isOwner && !isSelf
          ? `<button type="button" class="btn-member-kick font-mono" data-kick-user="${escapeHTML(m.username)}" title="Kick ${escapeHTML(m.username)}">Kick</button>`
          : '';
      node.innerHTML = `
        <span class="user-presence-dot${m.online ? '' : ' offline'}"></span>
        <span class="user-node-handle">${escapeHTML(m.username)}${isSelf ? ' (you)' : ''}</span>
        ${ownerTag}${kickBtn}
      `;
      frag.appendChild(node);
    }
    ctx.dom.usersList.replaceChildren(frag);
  }

  function renderRoomBanner() {
    const room = state.activeRoom;
    if (!room) {
      rdom.roomBanner.classList.add('hidden');
      if (rdom.historyStartText) {
        rdom.historyStartText.textContent =
          'OrbitChat transcript started. Persistent real-time chat.';
      }
      ctx.dom.messageInput.placeholder = 'Message transcript...';
      return;
    }
    rdom.roomBanner.classList.remove('hidden');
    rdom.roomBannerName.textContent = room.name;
    rdom.roomBannerCount.textContent = `${room.memberCount}/${room.maxCapacity}`;
    const isOwner = room.role === 'owner';
    rdom.roomSettingsBtn.classList.toggle('hidden', !isOwner);
    rdom.roomLeaveBtn.classList.toggle('hidden', isOwner);
    if (rdom.historyStartText) {
      rdom.historyStartText.textContent = `Private room "${room.name}" — isolated history for invited members only.`;
    }
    ctx.dom.messageInput.placeholder = `Message ${room.name}...`;
  }

  function renderSettingsModal() {
    const room = state.activeRoom;
    if (!room || room.role !== 'owner') return;
    rdom.settingsRoomMeta.textContent = `${room.memberCount}/${room.maxCapacity} members`;
    rdom.settingsRoomName.value = room.name;
    rdom.settingsRoomCap.value = room.maxCapacity;

    const invites = state.activeRoomInvites || [];
    if (invites.length === 0) {
      rdom.activeInvitesList.innerHTML =
        '<div class="field-hint">No active invitations. Generate one to invite friends.</div>';
    } else {
      rdom.activeInvitesList.innerHTML = invites
        .map((inv) => {
          const exp = new Date(inv.expiresAt).toLocaleDateString([], {
            month: 'short',
            day: 'numeric'
          });
          return `<div class="invite-row"><span>Active invite · expires ${escapeHTML(exp)}</span><button type="button" class="btn-channel-action" data-revoke-id="${escapeHTML(inv.id)}">Revoke</button></div>`;
        })
        .join('');
    }

    const members = state.activeRoomMembers || [];
    rdom.settingsMembersList.innerHTML = members
      .map((m) => {
        const badge = m.role === 'owner' ? '<span class="member-badge">OWNER</span>' : '';
        const action =
          m.role !== 'owner'
            ? `<button type="button" class="btn-member-kick font-mono" data-kick-user="${escapeHTML(m.username)}">Kick</button>`
            : '';
        return `<div class="settings-member-row"><span class="user-presence-dot${m.online ? '' : ' offline'}"></span><span class="user-node-handle">${escapeHTML(m.username)}</span>${badge}${action}</div>`;
      })
      .join('');
  }

  function showGeneratedInvite(invite) {
    if (!invite || !invite.code) return;
    rdom.genInviteLink.textContent = buildInviteUrl(invite.code);
    rdom.genInviteBox.classList.remove('hidden');
    rdom.genInviteNote.classList.remove('hidden');
  }

  function switchToGlobal() {
    state.activeRoomId = null;
    state.activeRoom = null;
    state.activeRoomMembers = [];
    state.activeRoomInvites = [];
    state.activeTypers.clear();
    ctx.dom.typingIndicator.classList.add('hidden');
    ctx.clearReplyTarget();
    renderChannelBar();
    renderRoomBanner();
    renderMessagesList(state.globalMessages);
    renderRoomMembersSidebar();
  }

  function upsertRoomSummary(room) {
    const idx = state.rooms.findIndex((r) => r.id === room.id);
    if (idx >= 0) state.rooms[idx] = { ...state.rooms[idx], ...room };
    else state.rooms.unshift(room);
    renderChannelBar();
  }

  function removeRoomSummary(roomId) {
    state.rooms = state.rooms.filter((r) => r.id !== roomId);
    if (state.activeRoomId === roomId) {
      closeModalEl(rdom.settingsModal);
      switchToGlobal();
    } else {
      renderChannelBar();
    }
  }

  function handleKickClick(username) {
    if (!state.activeRoomId || !username) return;
    openConfirm({
      title: 'Kick Member',
      message: `Remove @${username} from "${state.activeRoom?.name || 'this room'}"? They will immediately lose access to live messages.`,
      confirmLabel: 'Kick',
      onConfirm: () => {
        state.socket?.emit('room:kick', { roomId: state.activeRoomId, username });
      }
    });
  }

  // Modal close bindings
  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => {
      const target = document.getElementById(el.getAttribute('data-close-modal'));
      closeModalEl(target);
    });
  });

  rdom.confirmCancelBtn.addEventListener('click', closeConfirm);
  rdom.confirmAcceptBtn.addEventListener('click', () => {
    const fn = confirmCallback;
    closeConfirm();
    if (typeof fn === 'function') fn();
  });

  rdom.openCreateBtn.addEventListener('click', () => {
    if (!state.isVerified) {
      openModalEl(rdom.unavailableModal);
      return;
    }
    showInlineError(rdom.createError, '');
    rdom.roomNameInput.value = '';
    rdom.roomCapacityInput.value = '5';
    rdom.roomAutoInvite.checked = true;
    openModalEl(rdom.createModal);
    rdom.roomNameInput.focus();
  });

  rdom.openJoinBtn.addEventListener('click', () => {
    showInlineError(rdom.joinError, '');
    if (state.pendingInviteCode) {
      rdom.inviteCodeInput.value = state.pendingInviteCode;
    }
    openModalEl(rdom.joinModal);
    rdom.inviteCodeInput.focus();
  });

  rdom.tabGlobal.addEventListener('click', switchToGlobal);

  rdom.roomTabsList.addEventListener('click', (e) => {
    const tab = e.target.closest('.channel-tab[data-room-id]');
    if (!tab) return;
    const roomId = tab.getAttribute('data-room-id');
    if (roomId && state.socket) {
      state.socket.emit('room:open', { roomId });
    }
  });

  rdom.roomSettingsBtn.addEventListener('click', () => {
    if (!state.activeRoom || state.activeRoom.role !== 'owner') return;
    showInlineError(rdom.settingsError, '');
    rdom.genInviteBox.classList.add('hidden');
    rdom.genInviteNote.classList.add('hidden');
    renderSettingsModal();
    state.socket?.emit('room:invite:list', { roomId: state.activeRoom.id });
    openModalEl(rdom.settingsModal);
  });

  rdom.roomLeaveBtn.addEventListener('click', () => {
    if (!state.activeRoom) return;
    openConfirm({
      title: 'Leave Room',
      message: `Leave "${state.activeRoom.name}"? You will need a valid invite to rejoin.`,
      confirmLabel: 'Leave',
      onConfirm: () => state.socket?.emit('room:leave', { roomId: state.activeRoom.id })
    });
  });

  rdom.deleteRoomBtn.addEventListener('click', () => {
    if (!state.activeRoom) return;
    openConfirm({
      title: 'Delete Room',
      message: `Permanently close "${state.activeRoom.name}"? All members will be disconnected and all invitations revoked.`,
      confirmLabel: 'Delete Room',
      onConfirm: () => state.socket?.emit('room:delete', { roomId: state.activeRoom.id })
    });
  });

  ctx.dom.usersList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kick-user]');
    if (btn) handleKickClick(btn.getAttribute('data-kick-user'));
  });

  rdom.settingsMembersList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kick-user]');
    if (btn) handleKickClick(btn.getAttribute('data-kick-user'));
  });

  rdom.activeInvitesList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-revoke-id]');
    if (!btn || !state.activeRoomId) return;
    const inviteId = btn.getAttribute('data-revoke-id');
    state.socket?.emit('room:invite:revoke', { roomId: state.activeRoomId, inviteId });
  });

  rdom.copyInviteBtn.addEventListener('click', () => {
    copyText(rdom.genInviteLink.textContent || '', rdom.copyInviteBtn, 'Copy');
  });

  rdom.genInviteBtn.addEventListener('click', () => {
    if (!state.activeRoomId) return;
    state.socket?.emit('room:invite:create', {
      roomId: state.activeRoomId,
      expiresInHours: 168,
      revokeExisting: false
    });
  });

  rdom.revokeAllBtn.addEventListener('click', () => {
    if (!state.activeRoomId) return;
    openConfirm({
      title: 'Revoke All Invitations',
      message: 'Revoke every active invitation link for this room?',
      confirmLabel: 'Revoke All',
      onConfirm: () => state.socket?.emit('room:invite:revoke', { roomId: state.activeRoomId })
    });
  });

  rdom.createForm.addEventListener('submit', () => {
    showInlineError(rdom.createError, '');
    const name = rdom.roomNameInput.value.trim();
    const maxCapacity = Number(rdom.roomCapacityInput.value);
    if (!name || name.length > 40) {
      showInlineError(rdom.createError, 'Room name must be 1–40 characters.');
      return;
    }
    if (!Number.isInteger(maxCapacity) || maxCapacity < 2 || maxCapacity > 20) {
      showInlineError(rdom.createError, 'Capacity must be a whole number from 2 to 20.');
      return;
    }
    state.socket?.emit('room:create', {
      name,
      maxCapacity,
      generateInvite: rdom.roomAutoInvite.checked
    });
  });

  rdom.joinForm.addEventListener('submit', () => {
    showInlineError(rdom.joinError, '');
    const code = extractInviteCode(rdom.inviteCodeInput.value);
    if (code.length < 8) {
      showInlineError(rdom.joinError, 'Enter a valid invitation code or link.');
      return;
    }
    state.socket?.emit('room:join', { code });
  });

  rdom.updateRoomForm.addEventListener('submit', () => {
    if (!state.activeRoomId) return;
    showInlineError(rdom.settingsError, '');
    const name = rdom.settingsRoomName.value.trim();
    const maxCapacity = Number(rdom.settingsRoomCap.value);
    if (!name || name.length > 40) {
      showInlineError(rdom.settingsError, 'Room name must be 1–40 characters.');
      return;
    }
    if (!Number.isInteger(maxCapacity) || maxCapacity < 2 || maxCapacity > 20) {
      showInlineError(rdom.settingsError, 'Capacity must be between 2 and 20.');
      return;
    }
    state.socket?.emit('room:update', { roomId: state.activeRoomId, name, maxCapacity });
  });

  ctx.rooms = {
    dom: rdom,
    showToast,
    openModalEl,
    closeModalEl,
    showInlineError,
    renderChannelBar,
    renderMessagesList,
    renderRoomMembersSidebar,
    renderRoomBanner,
    renderSettingsModal,
    showGeneratedInvite,
    switchToGlobal,
    upsertRoomSummary,
    removeRoomSummary
  };
})(window.OrbitChat);
