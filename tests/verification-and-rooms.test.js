import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as createClient } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import dbModule from '../db';
import appModule from '../src/chat-server';
import loggerModule from '../src/logger';

const { createDbClient } = dbModule;
const { createChatServer } = appModule;
const { createLogger } = loggerModule;

function waitForEvent(socket, eventName) {
  return new Promise((resolve) => {
    socket.once(eventName, resolve);
  });
}

async function seedVerifiedUser(db, username, reactors) {
  const msgs = [];
  for (let i = 0; i < 20; i++) {
    msgs.push(await db.saveMessage(username, `Unique community message #${i}`));
  }
  for (let i = 0; i < 10; i++) {
    await db.toggleReaction(msgs[i].id, reactors[i % reactors.length], '⚡');
  }
  return msgs;
}

describe('Community verification anti-abuse & private rooms', () => {
  const tempDirs = [];
  const makeTempDbPath = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitchat-rooms-'));
    tempDirs.push(dir);
    return path.join(dir, 'rooms.db');
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
  });

  it('enforces exact verification rules without leaking thresholds or allowing self/duplicate/spam farming', async () => {
    let clock = 1_000_000;
    const db = createDbClient({
      dbPath: makeTempDbPath(),
      supabaseUrl: '',
      supabaseKey: '',
      minMessageIntervalMs: 1500,
      nowFn: () => (clock += 2000),
      logger: createLogger({ level: 'silent' })
    });

    await db.claimOrAuthenticateUser('alice');
    await db.claimOrAuthenticateUser('bob');

    // 19 valid messages + 10 valid reactions -> must NOT qualify
    const msgs = [];
    for (let i = 0; i < 19; i++) {
      msgs.push(await db.saveMessage('alice', `Message number ${i}`));
    }
    for (let i = 0; i < 10; i++) {
      await db.toggleReaction(msgs[i].id, 'bob', '👍');
    }
    // Self-reactions & duplicate emojis from bob on the same message must NOT count
    await db.toggleReaction(msgs[10].id, 'alice', '🔥');
    await db.toggleReaction(msgs[0].id, 'bob', '🔥');
    expect(await db.isUserVerified('alice')).toBe(false);

    // Unverified room creation attempt must return generic message with NO threshold numbers
    const blocked = await db.createRoom('alice', { name: 'Secret', maxCapacity: 5 });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/unavailable|participate/i);
    expect(blocked.error).not.toMatch(/20|10|%/);

    // 20th message with only 9 unique message/reactor pairs -> let's test dropping to 9
    const msg20 = await db.saveMessage('alice', 'Message number 19');
    expect(await db.isUserVerified('alice')).toBe(true); // now 20 msgs & 10 valid rx

    // Remove 1 reaction -> drops to 9 -> must revoke verification automatically
    await db.toggleReaction(msgs[9].id, 'bob', '👍');
    expect(await db.isUserVerified('alice')).toBe(false);

    // Restore 10th valid reaction -> verified again
    await db.toggleReaction(msgs[9].id, 'bob', '👍');
    expect(await db.isUserVerified('alice')).toBe(true);

    // Soft-delete 1 message -> drops to 19 valid messages -> revoked again
    await db.deleteMessage(msg20.id, 'alice');
    expect(await db.isUserVerified('alice')).toBe(false);

    // Spam duplicate text must NOT count as valid verification message
    await db.saveMessage('alice', 'Message number 18'); // duplicate of previous msg
    expect(await db.isUserVerified('alice')).toBe(false);

    // Fresh unique message qualifies again
    await db.saveMessage('alice', 'Genuine unique follow-up');
    expect(await db.isUserVerified('alice')).toBe(true);

    db.close();
  });

  it('rejects rapid-interval spam messages from counting toward verification', async () => {
    let clock = 5_000_000;
    const db = createDbClient({
      dbPath: makeTempDbPath(),
      supabaseUrl: '',
      supabaseKey: '',
      minMessageIntervalMs: 1500,
      nowFn: () => clock,
      logger: createLogger({ level: 'silent' })
    });
    await db.claimOrAuthenticateUser('spammer');
    await db.claimOrAuthenticateUser('helper');
    const first = await db.saveMessage('spammer', 'msg 0');
    await db.toggleReaction(first.id, 'helper', '👍');
    for (let i = 1; i < 25; i++) {
      clock += 200; // faster than 1500ms anti-spam window
      const m = await db.saveMessage('spammer', `rapid msg ${i}`);
      await db.toggleReaction(m.id, 'helper', '👍');
    }
    expect(await db.isUserVerified('spammer')).toBe(false);
    db.close();
  });

  it('handles full private room lifecycle, RBAC, capacity, kick eviction, isolation, and restart persistence', async () => {
    const dbPath = makeTempDbPath();
    let clock = 10_000_000;
    let db = createDbClient({
      dbPath,
      supabaseUrl: '',
      supabaseKey: '',
      minMessageIntervalMs: 0,
      nowFn: () => (clock += 50),
      logger: createLogger({ level: 'silent' })
    });
    let chat = createChatServer({ db, logger: createLogger({ level: 'silent' }) });
    await new Promise((resolve) => chat.server.listen(0, '127.0.0.1', resolve));
    let url = `http://127.0.0.1:${chat.server.address().port}`;

    const ownerAuth = await db.claimOrAuthenticateUser('owner');
    const m1Auth = await db.claimOrAuthenticateUser('member1');
    const m2Auth = await db.claimOrAuthenticateUser('member2');
    const intruderAuth = await db.claimOrAuthenticateUser('intruder');
    await seedVerifiedUser(db, 'owner', ['member1', 'member2']);

    const cOwner = createClient(url, { transports: ['websocket'] });
    const cM1 = createClient(url, { transports: ['websocket'] });
    const cM2 = createClient(url, { transports: ['websocket'] });
    const cInt = createClient(url, { transports: ['websocket'] });

    for (const [sock, u, t] of [
      [cOwner, 'owner', ownerAuth.token],
      [cM1, 'member1', m1Auth.token],
      [cM2, 'member2', m2Auth.token],
      [cInt, 'intruder', intruderAuth.token]
    ]) {
      const p = waitForEvent(sock, 'auth:success');
      sock.emit('auth:login', { username: u, token: t });
      await p;
    }

    // Unverified user forging isVerified in payload must be rejected
    const unvErr = waitForEvent(cInt, 'room:error');
    cInt.emit('room:create', { name: 'Hacked', maxCapacity: 5, isVerified: true });
    expect((await unvErr).error).toMatch(/unavailable/i);

    // Owner creates room with capacity 2 (owner + 1 member max) + invite
    const createdP = waitForEvent(cOwner, 'room:created');
    cOwner.emit('room:create', { name: 'Vault', maxCapacity: 2, generateInvite: true });
    const { room, invite } = await createdP;
    expect(room.name).toBe('Vault');
    expect(room.maxCapacity).toBe(2);
    expect(room.memberCount).toBe(1);
    expect(invite.code).toMatch(/^orb_/);

    // Intruder cannot open or message room even knowing room.id
    const openDeny = waitForEvent(cInt, 'room:error');
    cInt.emit('room:open', { roomId: room.id });
    expect((await openDeny).error).toMatch(/access/i);

    // Member1 joins via invite -> room is now 2/2 full
    const m1Joined = waitForEvent(cM1, 'room:joined');
    cM1.emit('room:join', { code: invite.code });
    expect((await m1Joined).room.memberCount).toBe(2);

    // Member2 cannot exceed capacity 2/2
    const fullErr = waitForEvent(cM2, 'room:error');
    cM2.emit('room:join', { code: invite.code });
    expect((await fullErr).error).toMatch(/full/i);

    // Non-owner cannot change settings or kick owner
    const denyUpdate = waitForEvent(cM1, 'room:error');
    cM1.emit('room:update', { roomId: room.id, name: 'Stolen' });
    expect((await denyUpdate).error).toMatch(/owner/i);

    const denyKick = waitForEvent(cM1, 'room:error');
    cM1.emit('room:kick', { roomId: room.id, username: 'owner' });
    expect((await denyKick).error).toMatch(/owner/i);

    // Owner cannot shrink capacity below current member count (2), can rename & grow to 3
    const shrinkErr = waitForEvent(cOwner, 'room:error');
    cOwner.emit('room:update', { roomId: room.id, maxCapacity: 1 });
    expect((await shrinkErr).error).toMatch(/between 2 and 20/i);

    const updP = waitForEvent(cOwner, 'room:updated');
    cOwner.emit('room:update', { roomId: room.id, name: 'Core Vault', maxCapacity: 3 });
    const updated = await updP;
    expect(updated.room.name).toBe('Core Vault');
    expect(updated.room.maxCapacity).toBe(3);

    // Owner cannot shrink capacity from 3 to 2 after 2 members — wait, shrink to 2 IS valid for 2 members; verify 3rd joining & shrinking below active count works!

    // Room messaging stays isolated from global chat
    let globalLeaked = false;
    cInt.on('chat:message', () => {
      globalLeaked = true;
    });
    const roomMsgP = waitForEvent(cM1, 'room:message');
    cOwner.emit('room:message:send', { roomId: room.id, text: 'Top secret note' });
    const roomMsg = await roomMsgP;
    expect(roomMsg.text).toBe('Top secret note');
    expect(roomMsg.roomId).toBe(room.id);

    const roomRxP = waitForEvent(cOwner, 'room:reaction:update');
    cM1.emit('room:reaction:toggle', { roomId: room.id, messageId: roomMsg.id, emoji: '🚀' });
    const roomRx = await roomRxP;
    expect(roomRx.reactions['🚀']).toEqual(['member1']);
    await new Promise((r) => setTimeout(r, 80));
    expect(globalLeaked).toBe(false);

    // Owner kicks member1 -> immediate eviction + blocked from rejoining with same invite
    const kickedP = waitForEvent(cM1, 'room:kicked');
    cOwner.emit('room:kick', { roomId: room.id, username: 'member1' });
    expect((await kickedP).roomId).toBe(room.id);

    const rejoinBlocked = waitForEvent(cM1, 'room:error');
    cM1.emit('room:join', { code: invite.code });
    expect((await rejoinBlocked).error).toMatch(/removed/i);

    // Shut down server & DB completely and restart on the same SQLite file to verify persistence
    for (const s of [cOwner, cM1, cM2, cInt]) s.disconnect();
    await new Promise((resolve) => chat.io.close(() => resolve()));
    if (chat.server.listening) await new Promise((resolve) => chat.server.close(resolve));
    db.close();

    db = createDbClient({
      dbPath,
      supabaseUrl: '',
      supabaseKey: '',
      logger: createLogger({ level: 'silent' })
    });
    chat = createChatServer({ db, logger: createLogger({ level: 'silent' }) });
    await new Promise((resolve) => chat.server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${chat.server.address().port}`;

    const cOwner2 = createClient(url, { transports: ['websocket'] });
    const auth2 = waitForEvent(cOwner2, 'auth:success');
    cOwner2.emit('auth:login', { username: 'owner', token: ownerAuth.token });
    const authData = await auth2;
    expect(authData.rooms.some((r) => r.id === room.id && r.name === 'Core Vault')).toBe(true);

    const openedP = waitForEvent(cOwner2, 'room:opened');
    cOwner2.emit('room:open', { roomId: room.id });
    const opened = await openedP;
    expect(
      opened.messages.some(
        (m) => m.text === 'Top secret note' && m.reactions['🚀']?.[0] === 'member1'
      )
    ).toBe(true);

    // Revoke invite -> member2 cannot join
    const revokedP = waitForEvent(cOwner2, 'room:invite:revoked');
    cOwner2.emit('room:invite:revoke', { roomId: room.id });
    await revokedP;

    const cM2b = createClient(url, { transports: ['websocket'] });
    const m2a = waitForEvent(cM2b, 'auth:success');
    cM2b.emit('auth:login', { username: 'member2', token: m2Auth.token });
    await m2a;
    const revErr = waitForEvent(cM2b, 'room:error');
    cM2b.emit('room:join', { code: invite.code });
    expect((await revErr).error).toMatch(/revoked/i);

    // Delete room -> removed cleanly
    const delP = waitForEvent(cOwner2, 'room:deleted');
    cOwner2.emit('room:delete', { roomId: room.id });
    expect((await delP).roomId).toBe(room.id);

    cOwner2.disconnect();
    cM2b.disconnect();
    await new Promise((resolve) => chat.io.close(() => resolve()));
    if (chat.server.listening) await new Promise((resolve) => chat.server.close(resolve));
    db.close();
  });
});
