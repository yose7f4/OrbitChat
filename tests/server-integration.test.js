import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { io as createClient } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import appModule from '../src/chat-server';
import dbModule from '../db';
import loggerModule from '../src/logger';

const { createChatServer } = appModule;
const { createDbClient } = dbModule;
const { createLogger } = loggerModule;

function waitForEvent(socket, eventName) {
  return new Promise((resolve) => {
    socket.once(eventName, resolve);
  });
}

describe('HTTP & Socket.io server integration', () => {
  let tmpDir;
  let db;
  let chat;
  let baseUrl;
  let sockets;

  beforeEach(async () => {
    sockets = [];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitchat-srv-'));
    db = createDbClient({
      dbPath: path.join(tmpDir, 'srv.db'),
      supabaseUrl: '',
      supabaseKey: '',
      logger: createLogger({ level: 'silent' })
    });
    chat = createChatServer({
      db,
      logger: createLogger({ level: 'silent' })
    });

    await new Promise((resolve) => chat.server.listen(0, '127.0.0.1', resolve));
    const addr = chat.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    for (const sock of sockets) {
      sock.disconnect();
    }
    await new Promise((resolve) => chat.io.close(() => resolve()));
    if (chat.server.listening) {
      await new Promise((resolve) => chat.server.close(resolve));
    }
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves pre-compressed static assets with ETag, 304, WASM, and CSP headers', async () => {
    const res = await request(chat.app).get('/').set('Accept-Encoding', 'gzip');
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['content-security-policy']).toContain('wasm-unsafe-eval');
    expect(res.headers.etag).toBeTruthy();

    const notModified = await request(chat.app).get('/').set('If-None-Match', res.headers.etag);
    expect(notModified.status).toBe(304);

    for (const scriptPath of [
      '/js/chat-utils.js',
      '/js/chat-ui.js',
      '/js/rooms-ui.js',
      '/js/chat-socket.js',
      '/js/rooms-socket.js',
      '/js/blackhole-shaders.js',
      '/js/blackhole-renderer.js'
    ]) {
      const scriptRes = await request(chat.app).get(scriptPath);
      expect(scriptRes.status).toBe(200);
    }

    const wasmRes = await request(chat.app).get('/wasm/orbit_blackhole.wasm');
    expect(wasmRes.status).toBe(200);
    expect(wasmRes.headers['content-type']).toContain('application/wasm');
  });

  it('validates and authenticates via POST /api/auth without exposing existing tokens', async () => {
    const invalid = await request(chat.app).post('/api/auth').send({ username: '   ' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.success).toBe(false);

    const claim = await request(chat.app).post('/api/auth').send({ username: 'alpha' });
    expect(claim.status).toBe(200);
    expect(claim.body.success).toBe(true);
    expect(claim.body.isNew).toBe(true);
    expect(claim.body.token).toMatch(/^key_/);

    const dup = await request(chat.app).post('/api/auth').send({ username: 'alpha' });
    expect(dup.status).toBe(401);

    const login = await request(chat.app)
      .post('/api/auth')
      .send({ username: 'alpha', token: claim.body.token });
    expect(login.status).toBe(200);
    expect(login.body.isNew).toBe(false);
    expect(login.body.token).toBeUndefined();
  });

  it('broadcasts messages, replies, reactions, and typing events between clients', async () => {
    const c1 = createClient(baseUrl, { transports: ['websocket'] });
    const c2 = createClient(baseUrl, { transports: ['websocket'] });
    sockets.push(c1, c2);

    const c1Auth = waitForEvent(c1, 'auth:success');
    c1.emit('auth:login', { username: 'userOne' });
    const auth1 = await c1Auth;
    expect(auth1.username).toBe('userOne');

    const c2Auth = waitForEvent(c2, 'auth:success');
    c2.emit('auth:login', { username: 'userTwo' });
    const auth2 = await c2Auth;
    expect(auth2.onlineUsers).toContain('userOne');
    expect(auth2.onlineUsers).toContain('userTwo');

    const msgPromiseC1 = waitForEvent(c1, 'chat:message');
    const msgPromiseC2 = waitForEvent(c2, 'chat:message');
    c1.emit('chat:send', { text: 'hello from 1', clientMsgId: 'c_1' });
    const [m1, m2] = await Promise.all([msgPromiseC1, msgPromiseC2]);
    expect(m1.clientMsgId).toBe('c_1');
    expect(m2.text).toBe('hello from 1');

    const replyPromise = waitForEvent(c1, 'chat:message');
    c2.emit('chat:send', {
      text: 'reply from 2',
      replyTo: { id: m1.id, username: m1.username, text: m1.text }
    });
    const reply = await replyPromise;
    expect(reply.replyTo.id).toBe(m1.id);

    const rxPromise = waitForEvent(c2, 'reaction:update');
    c1.emit('reaction:toggle', { messageId: m1.id, emoji: '⚡' });
    const rxUpdate = await rxPromise;
    expect(rxUpdate.messageId).toBe(m1.id);
    expect(rxUpdate.reactions['⚡']).toEqual(['userOne']);

    const typingPromise = waitForEvent(c2, 'typing:update');
    c1.emit('typing:start');
    const typing = await typingPromise;
    expect(typing).toEqual({ username: 'userOne', isTyping: true });
  });
});
