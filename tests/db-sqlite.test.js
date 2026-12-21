import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import dbModule from '../db';
import loggerModule from '../src/logger';
import normalizeModule from '../src/db/normalize';

const { createDbClient } = dbModule;
const { createLogger } = loggerModule;
const { normalizeReplyTo, createBoundedMap } = normalizeModule;

describe('SQLite database client', () => {
  let tmpDir;
  let db;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitchat-db-'));
    db = createDbClient({
      dbPath: path.join(tmpDir, 'test.db'),
      supabaseUrl: '',
      supabaseKey: '',
      logger: createLogger({ level: 'silent' })
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('uses sqlite adapter when supabase credentials are absent', () => {
    expect(db.adapterType).toBe('sqlite');
  });

  it('claims handles, rejects duplicates without key, and authenticates with valid key', async () => {
    const claim = await db.claimOrAuthenticateUser('!alice');
    expect(claim.success).toBe(true);
    expect(claim.isNew).toBe(true);
    expect(claim.token.startsWith('key_')).toBe(true);

    const dup = await db.claimOrAuthenticateUser('!alice');
    expect(dup.success).toBe(false);
    expect(dup.error).toContain('already claimed');

    const ok = await db.claimOrAuthenticateUser('!alice', claim.token);
    expect(ok.success).toBe(true);
    expect(ok.isNew).toBe(false);
    expect(ok.token).toBe(claim.token);

    const bad = await db.claimOrAuthenticateUser('!alice', 'wrong_key_123');
    expect(bad.success).toBe(false);
  });

  it('enforces exact case sensitivity, symbol support, and length bounds', async () => {
    const upper = await db.claimOrAuthenticateUser('TestUser');
    const lower = await db.claimOrAuthenticateUser('testuser');
    expect(upper.success).toBe(true);
    expect(lower.success).toBe(true);
    expect(upper.token).not.toBe(lower.token);

    expect((await db.claimOrAuthenticateUser('A_b$1')).success).toBe(true);
    expect((await db.claimOrAuthenticateUser('123456789012345678901')).success).toBe(false);
    expect((await db.claimOrAuthenticateUser('   ')).success).toBe(false);
    expect((await db.claimOrAuthenticateUser(42)).success).toBe(false);
  });

  it('persists messages, replies, and emoji reaction toggles across reads', async () => {
    const user = await db.claimOrAuthenticateUser('orbit');
    const msg = await db.saveMessage(user.username, 'Hello world from Orbit!');
    expect(msg.id).toBeGreaterThan(0);
    expect(msg.text).toBe('Hello world from Orbit!');

    const reply = await db.saveMessage(user.username, 'Replying to hello!', {
      id: msg.id,
      username: msg.username,
      text: msg.text
    });
    expect(reply.replyTo).toEqual({
      id: msg.id,
      username: msg.username,
      text: msg.text
    });

    const addRx = await db.toggleReaction(msg.id, user.username, '🚀');
    expect(addRx.reacted).toBe(true);
    expect(addRx.reactions['🚀']).toEqual([user.username]);

    const recent = await db.getRecentMessages(10);
    const foundMsg = recent.find((m) => m.id === msg.id);
    const foundReply = recent.find((m) => m.id === reply.id);
    expect(foundMsg.reactions['🚀']).toEqual([user.username]);
    expect(foundReply.replyTo.id).toBe(msg.id);

    const removeRx = await db.toggleReaction(msg.id, user.username, '🚀');
    expect(removeRx.reacted).toBe(false);
    expect(removeRx.reactions['🚀']).toBeUndefined();
  });

  it('normalizes invalid reply objects and enforces bounded cache eviction', () => {
    expect(normalizeReplyTo(null)).toBeNull();
    expect(normalizeReplyTo({})).toBeNull();
    expect(normalizeReplyTo({ id: -5, username: 'bob', text: 'hi' })).toEqual({
      id: null,
      username: 'bob',
      text: 'hi'
    });

    const cache = createBoundedMap(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.has('a')).toBe(false);
    expect(cache.get('b')).toBe(2);
    expect(cache.get('c')).toBe(3);
  });

  it('rejects invalid message and reaction arguments cleanly', async () => {
    expect(await db.saveMessage('', 'hi')).toBeNull();
    expect(await db.saveMessage('u', '   ')).toBeNull();
    expect(await db.saveMessage('u', 'a'.repeat(1001))).toBeNull();
    expect(await db.toggleReaction(0, 'u', '🔥')).toBeNull();
    expect(await db.toggleReaction(1, 'u', '')).toBeNull();
    expect(await db.toggleReaction(1, 'u', 'x'.repeat(17))).toBeNull();
  });
});
