import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { io as createClient } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import dbModule from '../db';
import appModule from '../src/chat-server';
import securityModule from '../src/security';
import loggerModule from '../src/logger';

const { createDbClient } = dbModule;
const { createChatServer } = appModule;
const { hashToken, safeEqualHex, verifyStoredToken, getAllowedOrigins, isOriginAllowed } =
  securityModule;
const { createLogger } = loggerModule;

function waitForEvent(socket, eventName) {
  return new Promise((resolve) => {
    socket.once(eventName, resolve);
  });
}

describe('Security hardening', () => {
  const tempDirs = [];
  const makeTempDbPath = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitchat-sec-'));
    tempDirs.push(dir);
    return path.join(dir, 'sec.db');
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
    delete process.env.VERCEL;
  });

  it('stores only SHA-256 token hashes and migrates legacy plaintext tokens seamlessly', async () => {
    const dbPath = makeTempDbPath();
    // Create a legacy DB table containing a plaintext token
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE users (
        username TEXT PRIMARY KEY,
        secret_token TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO users (username, secret_token, created_at) VALUES ('legacyUser', 'key_old_plain_123', 1000);
    `);
    raw.close();

    const db = createDbClient({
      dbPath,
      supabaseUrl: '',
      supabaseKey: '',
      logger: createLogger({ level: 'silent' })
    });

    // Existing legacy user must authenticate with their original key
    const ok = await db.claimOrAuthenticateUser('legacyUser', 'key_old_plain_123');
    expect(ok.success).toBe(true);
    expect(ok.isNew).toBe(false);
    expect(ok.token).toBeUndefined(); // Never re-expose token

    // Wrong key rejected
    const bad = await db.claimOrAuthenticateUser('legacyUser', 'key_wrong');
    expect(bad.success).toBe(false);

    // New user also stored hashed only
    const created = await db.claimOrAuthenticateUser('newSecure');
    expect(created.success).toBe(true);
    expect(created.token).toMatch(/^key_[0-9a-f]{48}$/);
    db.close();

    const verifyRaw = new DatabaseSync(dbPath);
    const rows = verifyRaw
      .prepare('SELECT username, secret_token, secret_token_hash FROM users')
      .all();
    verifyRaw.close();

    for (const row of rows) {
      expect(row.secret_token).toBeNull();
      expect(row.secret_token_hash).toMatch(/^[0-9a-f]{64}$/);
    }
    const legacyRow = rows.find((r) => r.username === 'legacyUser');
    expect(legacyRow.secret_token_hash).toBe(hashToken('key_old_plain_123'));
  });

  it('compares hashes safely and redacts sensitive logger metadata', () => {
    const h = hashToken('key_abc');
    expect(safeEqualHex(h, h)).toBe(true);
    expect(safeEqualHex(h, 'short')).toBe(false);
    expect(verifyStoredToken('key_abc', h).match).toBe(true);
    expect(verifyStoredToken('key_xyz', h).match).toBe(false);

    const lines = [];
    const log = createLogger({ level: 'info', stream: { write: (s) => lines.push(s) } });
    log.info('auth_attempt', {
      username: 'alice',
      token: 'key_secret',
      inviteCode: 'orb_xyz',
      nested: { secretKey: 'abc' }
    });
    const parsed = JSON.parse(lines[0]);
    expect(parsed.meta.username).toBe('alice');
    expect(parsed.meta.token).toBe('[REDACTED]');
    expect(parsed.meta.inviteCode).toBe('[REDACTED]');
    expect(parsed.meta.nested.secretKey).toBe('[REDACTED]');
  });

  it('enforces explicit CORS allowlist and rejects untrusted origins', () => {
    const allowed = getAllowedOrigins(['https://orbitchat-alpha.vercel.app']);
    expect(isOriginAllowed('https://orbitchat-alpha.vercel.app', allowed)).toBe(true);
    expect(isOriginAllowed('https://orbitchat-alpha.vercel.app/', allowed)).toBe(true);
    expect(isOriginAllowed('https://evil.example', allowed)).toBe(false);
    expect(isOriginAllowed(undefined, allowed)).toBe(true);
  });

  it('refuses ephemeral /tmp fallback on Vercel without persistent Supabase config', () => {
    process.env.VERCEL = '1';
    expect(() =>
      createDbClient({
        supabaseUrl: '',
        supabaseKey: '',
        logger: createLogger({ level: 'silent' })
      })
    ).toThrow(/Persistent database required/i);
  });

  it('rate-limits HTTP brute-force login attempts with temporary cooldown', async () => {
    const db = createDbClient({
      dbPath: makeTempDbPath(),
      supabaseUrl: '',
      supabaseKey: '',
      logger: createLogger({ level: 'silent' })
    });
    const chat = createChatServer({
      db,
      logger: createLogger({ level: 'silent' }),
      rateLimits: {
        authHttp: { windowMs: 60_000, maxAttempts: 50, cooldownMs: 60_000 },
        authFail: { windowMs: 60_000, maxAttempts: 3, cooldownMs: 60_000 }
      }
    });

    await request(chat.app).post('/api/auth').send({ username: 'victim' }).expect(200);
    for (let i = 0; i < 3; i++) {
      await request(chat.app)
        .post('/api/auth')
        .send({ username: 'victim', token: `wrong_${i}` })
        .expect(401);
    }
    const locked = await request(chat.app)
      .post('/api/auth')
      .send({ username: 'victim', token: 'wrong_4' });
    expect(locked.status).toBe(429);
    expect(locked.headers['retry-after']).toBeTruthy();

    db.close();
  });

  it('cleans up previous presence when same socket re-authenticates as another user', async () => {
    const db = createDbClient({
      dbPath: makeTempDbPath(),
      supabaseUrl: '',
      supabaseKey: '',
      logger: createLogger({ level: 'silent' })
    });
    const chat = createChatServer({ db, logger: createLogger({ level: 'silent' }) });
    await new Promise((resolve) => chat.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${chat.server.address().port}`;
    const c = createClient(url, { transports: ['websocket'] });

    const a1 = waitForEvent(c, 'auth:success');
    c.emit('auth:login', { username: 'firstUser' });
    await a1;
    expect(Array.from(chat.userSockets.keys())).toEqual(['firstUser']);

    const a2 = waitForEvent(c, 'auth:success');
    c.emit('auth:login', { username: 'secondUser' });
    const res2 = await a2;
    expect(res2.onlineUsers).toEqual(['secondUser']);
    expect(chat.userSockets.has('firstUser')).toBe(false);
    expect(chat.userSockets.get('secondUser').size).toBe(1);

    c.disconnect();
    await new Promise((resolve) => chat.io.close(() => resolve()));
    if (chat.server.listening) await new Promise((resolve) => chat.server.close(resolve));
    db.close();
  });

  it('rejects Socket.IO connections from disallowed origins', async () => {
    const db = createDbClient({
      dbPath: makeTempDbPath(),
      supabaseUrl: '',
      supabaseKey: '',
      logger: createLogger({ level: 'silent' })
    });
    const chat = createChatServer({
      db,
      logger: createLogger({ level: 'silent' }),
      allowedOrigins: ['https://orbitchat-alpha.vercel.app']
    });
    await new Promise((resolve) => chat.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${chat.server.address().port}`;

    const badClient = createClient(url, {
      transports: ['polling'],
      extraHeaders: { origin: 'https://malicious.example' }
    });
    const err = await waitForEvent(badClient, 'connect_error');
    expect(err.message).toMatch(/xhr poll error|CORS|origin/i);
    badClient.disconnect();

    await new Promise((resolve) => chat.io.close(() => resolve()));
    if (chat.server.listening) await new Promise((resolve) => chat.server.close(resolve));
    db.close();
  });
});
