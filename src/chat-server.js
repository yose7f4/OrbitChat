const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const defaultExpress = require('express');
const { Server } = require('socket.io');
const defaultDb = require('../db');
const { logger: defaultLogger } = require('./logger');
const {
  createRateLimiter,
  getAllowedOrigins,
  isOriginAllowed,
  getClientIp
} = require('./security');
const {
  parseAuthPayload,
  parseChatSendPayload,
  parseMessageDeletePayload,
  parseReactionTogglePayload
} = require('./validation');
const { roomChannel, createRoomPresenceTracker, registerRoomHandlers } = require('./room-handlers');

const DEFAULT_ASSET_SPECS = [
  { route: '/', file: 'index.html', type: 'text/html; charset=utf-8' },
  { route: '/index.html', file: 'index.html', type: 'text/html; charset=utf-8' },
  { route: '/style.css', file: 'style.css', type: 'text/css; charset=utf-8' },
  {
    route: '/js/chat-utils.js',
    file: 'js/chat-utils.js',
    type: 'application/javascript; charset=utf-8'
  },
  { route: '/js/chat-ui.js', file: 'js/chat-ui.js', type: 'application/javascript; charset=utf-8' },
  {
    route: '/js/chat-socket.js',
    file: 'js/chat-socket.js',
    type: 'application/javascript; charset=utf-8'
  },
  {
    route: '/js/rooms-ui.js',
    file: 'js/rooms-ui.js',
    type: 'application/javascript; charset=utf-8'
  },
  {
    route: '/js/rooms-socket.js',
    file: 'js/rooms-socket.js',
    type: 'application/javascript; charset=utf-8'
  },
  {
    route: '/js/blackhole-shaders.js',
    file: 'js/blackhole-shaders.js',
    type: 'application/javascript; charset=utf-8'
  },
  {
    route: '/js/blackhole-renderer.js',
    file: 'js/blackhole-renderer.js',
    type: 'application/javascript; charset=utf-8'
  },
  {
    route: '/wasm/orbit_blackhole.wasm',
    file: 'wasm/orbit_blackhole.wasm',
    type: 'application/wasm'
  }
];

function preloadStaticAssets(publicDir, specs, logger) {
  const assets = new Map();
  for (const spec of specs) {
    try {
      const raw = fs.readFileSync(path.join(publicDir, spec.file));
      const etag = `W/"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`;
      assets.set(spec.route, {
        type: spec.type,
        etag,
        raw,
        gzip: zlib.gzipSync(raw, { level: 6 }),
        br: zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
        })
      });
    } catch (err) {
      logger.warn('static_preload_skipped', { file: spec.file, message: err.message });
    }
  }
  return assets;
}

function createChatServer(options = {}) {
  const express = options.express || defaultExpress;
  const db = options.db || defaultDb;
  const logger = options.logger || defaultLogger;
  const publicDir = options.publicDir || path.join(__dirname, '..', 'public');
  const assetSpecs = options.assetSpecs || DEFAULT_ASSET_SPECS;
  const allowedOrigins = getAllowedOrigins(options.allowedOrigins);
  const rlCfg = options.rateLimits || {};

  const limiters = {
    authHttp: createRateLimiter(
      rlCfg.authHttp || { windowMs: 60_000, maxAttempts: 12, cooldownMs: 120_000 }
    ),
    authSocket: createRateLimiter(
      rlCfg.authSocket || { windowMs: 60_000, maxAttempts: 12, cooldownMs: 120_000 }
    ),
    authFail: createRateLimiter(
      rlCfg.authFail || { windowMs: 60_000, maxAttempts: 6, cooldownMs: 180_000 }
    ),
    messageSend: createRateLimiter(
      rlCfg.messageSend || { windowMs: 10_000, maxAttempts: 12, cooldownMs: 15_000 }
    ),
    reactionToggle: createRateLimiter(
      rlCfg.reactionToggle || { windowMs: 10_000, maxAttempts: 25, cooldownMs: 15_000 }
    ),
    inviteJoin: createRateLimiter(
      rlCfg.inviteJoin || { windowMs: 60_000, maxAttempts: 10, cooldownMs: 120_000 }
    ),
    roomCreate: createRateLimiter(
      rlCfg.roomCreate || { windowMs: 60_000, maxAttempts: 5, cooldownMs: 60_000 }
    )
  };

  const app = express();
  app.set('trust proxy', 1);
  const server = http.createServer(app);
  const io = new Server(server, {
    maxHttpBufferSize: 16 * 1024,
    cors: {
      origin(origin, callback) {
        if (isOriginAllowed(origin, allowedOrigins)) {
          return callback(null, true);
        }
        logger.warn('cors_origin_rejected', { origin });
        return callback(new Error('Origin not allowed by CORS'));
      },
      methods: ['GET', 'POST']
    }
  });

  const staticAssets = preloadStaticAssets(publicDir, assetSpecs, logger);

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; frame-ancestors 'self';"
    );
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, error: 'Malformed JSON payload.' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ success: false, error: 'Request payload is too large.' });
    }
    return next(err);
  });

  app.get(Array.from(staticAssets.keys()), (req, res, next) => {
    const asset = staticAssets.get(req.path);
    if (!asset) return next();

    res.setHeader('Content-Type', asset.type);
    res.setHeader('ETag', asset.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', 'public, max-age=60, must-revalidate');

    if (req.headers['if-none-match'] === asset.etag) {
      return res.status(304).end();
    }

    const accept = req.headers['accept-encoding'] || '';
    if (accept.includes('br')) {
      res.setHeader('Content-Encoding', 'br');
      return res.end(asset.br);
    }
    if (accept.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.end(asset.gzip);
    }
    return res.end(asset.raw);
  });

  app.use(express.static(publicDir, { maxAge: '5m', etag: true }));

  app.post('/api/auth', async (req, res) => {
    const ip = getClientIp(req);
    const ipRate = limiters.authHttp.consume(ip);
    if (!ipRate.allowed) {
      res.setHeader('Retry-After', String(ipRate.retryAfterSec));
      return res.status(429).json({
        success: false,
        error: `Too many authentication requests. Please wait ${ipRate.retryAfterSec}s.`
      });
    }

    try {
      const parsed = parseAuthPayload(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error });
      }
      const failKey = `${ip}:${parsed.data.username}`;
      const failCheck = limiters.authFail.check(failKey);
      if (!failCheck.allowed) {
        res.setHeader('Retry-After', String(failCheck.retryAfterSec));
        return res.status(429).json({
          success: false,
          error: `Temporarily locked due to repeated failed attempts. Try again in ${failCheck.retryAfterSec}s.`
        });
      }

      const result = await db.claimOrAuthenticateUser(parsed.data.username, parsed.data.token);
      if (!result.success) {
        limiters.authFail.consume(failKey);
        return res.status(401).json({ success: false, error: result.error });
      }
      limiters.authFail.reset(failKey);
      return res.json(result);
    } catch (err) {
      logger.error('auth_http_error', { error: err });
      return res.status(500).json({ success: false, error: 'Internal server error' });
    }
  });

  // Track active online users: Map<username, Set<socketId>>
  const userSockets = new Map();
  const roomPresence = createRoomPresenceTracker();
  const getOnlineUsernames = () => Array.from(userSockets.keys());

  function detachCurrentUser(socket, currentUser, joinedRooms, announceLeave = true) {
    if (!currentUser) return;

    for (const roomId of joinedRooms) {
      socket.leave(roomChannel(roomId));
      roomPresence.remove(roomId, currentUser, socket.id);
      io.to(roomChannel(roomId)).emit('room:members:update', {
        roomId,
        onlineUsers: roomPresence.getOnlineUsernames(roomId)
      });
    }
    joinedRooms.clear();

    const set = userSockets.get(currentUser);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        userSockets.delete(currentUser);
        if (announceLeave) {
          socket.broadcast.emit('chat:system', {
            text: `${currentUser} left the chat.`,
            timestamp: Date.now()
          });
        }
        io.emit('presence:update', { onlineUsers: getOnlineUsernames() });
        socket.broadcast.emit('typing:update', { username: currentUser, isTyping: false });
      }
    }
    socket.data.username = null;
  }

  function emitVerificationIfChanged(username, isVerified, changed) {
    if (!changed) return;
    const sockets = userSockets.get(username);
    if (!sockets) return;
    for (const sid of sockets) {
      const targetSock = io.sockets.sockets.get(sid);
      if (targetSock) {
        targetSock.emit('verification:update', { isVerified: Boolean(isVerified) });
      }
    }
  }

  io.on('connection', (socket) => {
    let currentUser = null;
    const joinedRooms = new Set();
    socket.data.joinedRooms = joinedRooms;
    const ip = getClientIp(socket);

    socket.on('auth:login', async (payload) => {
      const rate = limiters.authSocket.consume(`${ip}:${socket.id}`);
      if (!rate.allowed) {
        return socket.emit('auth:error', {
          error: `Too many authentication attempts. Please wait ${rate.retryAfterSec}s.`
        });
      }

      try {
        const parsed = parseAuthPayload(payload);
        if (!parsed.success) {
          return socket.emit('auth:error', { error: parsed.error });
        }

        const failKey = `${ip}:${parsed.data.username}`;
        const failCheck = limiters.authFail.check(failKey);
        if (!failCheck.allowed) {
          return socket.emit('auth:error', {
            error: `Temporarily locked due to repeated failed attempts. Try again in ${failCheck.retryAfterSec}s.`
          });
        }

        const authResult = await db.claimOrAuthenticateUser(
          parsed.data.username,
          parsed.data.token
        );
        if (!authResult.success) {
          limiters.authFail.consume(failKey);
          return socket.emit('auth:error', { error: authResult.error });
        }
        limiters.authFail.reset(failKey);

        // Cleanly detach previous identity on repeated auth over the same socket
        if (currentUser && currentUser !== authResult.username) {
          detachCurrentUser(socket, currentUser, joinedRooms, true);
          currentUser = null;
        }

        currentUser = authResult.username;
        socket.data.username = currentUser;

        if (!userSockets.has(currentUser)) {
          userSockets.set(currentUser, new Set());
          socket.broadcast.emit('chat:system', {
            text: `${currentUser} joined the chat.`,
            timestamp: Date.now()
          });
        }
        userSockets.get(currentUser).add(socket.id);

        const [recentMessages, rooms, isVerified] = await Promise.all([
          db.getRecentMessages(100),
          db.listUserRooms ? db.listUserRooms(currentUser) : [],
          db.isUserVerified ? db.isUserVerified(currentUser) : Boolean(authResult.isVerified)
        ]);

        const responsePayload = {
          username: currentUser,
          isNew: authResult.isNew,
          isVerified: Boolean(isVerified),
          rooms,
          recentMessages,
          onlineUsers: getOnlineUsernames()
        };
        // Only return raw token once upon initial account creation
        if (authResult.isNew && authResult.token) {
          responsePayload.token = authResult.token;
        }

        socket.emit('auth:success', responsePayload);
        socket.broadcast.emit('presence:update', { onlineUsers: getOnlineUsernames() });
      } catch (err) {
        logger.error('socket_auth_error', { error: err });
        socket.emit('auth:error', { error: 'Authentication failed due to server error.' });
      }
    });

    socket.on('auth:logout', () => {
      if (!currentUser) return;
      detachCurrentUser(socket, currentUser, joinedRooms, true);
      currentUser = null;
      socket.emit('auth:logged_out');
    });

    socket.on('chat:send', async (payload) => {
      if (!currentUser) {
        return socket.emit('chat:error', { error: 'You are not logged in.' });
      }
      const rate = limiters.messageSend.consume(currentUser);
      if (!rate.allowed) {
        return socket.emit('chat:error', {
          error: 'Sending messages too quickly. Please slow down.'
        });
      }

      const parsed = parseChatSendPayload(payload);
      if (!parsed.success) {
        logger.warn('socket_chat_invalid_payload', { user: currentUser, error: parsed.error });
        return;
      }

      const savedMsg = await db.saveMessage(currentUser, parsed.data.text, parsed.data.replyTo);
      if (savedMsg) {
        if (parsed.data.clientMsgId) savedMsg.clientMsgId = parsed.data.clientMsgId;
        io.emit('chat:message', savedMsg);
        if (db.isUserVerified) {
          const verified = await db.isUserVerified(currentUser);
          socket.emit('verification:update', { isVerified: Boolean(verified) });
        }
      }
    });

    socket.on('chat:delete', async (payload) => {
      if (!currentUser || !db.deleteMessage) return;
      const parsed = parseMessageDeletePayload(payload);
      if (!parsed.success) return;
      const res = await db.deleteMessage(parsed.data.messageId, currentUser);
      if (res.deleted) {
        io.emit('chat:deleted', { messageId: parsed.data.messageId });
        emitVerificationIfChanged(currentUser, res.isVerified, true);
      }
    });

    socket.on('reaction:toggle', async (payload) => {
      if (!currentUser) return;
      const rate = limiters.reactionToggle.consume(currentUser);
      if (!rate.allowed) return;
      const parsed = parseReactionTogglePayload(payload);
      if (!parsed.success) {
        logger.warn('socket_reaction_invalid_payload', { user: currentUser, error: parsed.error });
        return;
      }

      const res = await db.toggleReaction(parsed.data.messageId, currentUser, parsed.data.emoji);
      if (res) {
        io.emit('reaction:update', {
          messageId: res.messageId,
          reactions: res.reactions
        });
        if (res.messageOwner && res.ownerVerificationChanged) {
          emitVerificationIfChanged(res.messageOwner, res.ownerVerified, true);
        }
      }
    });

    socket.on('typing:start', (payload) => {
      if (!currentUser) return;
      const roomId = payload && typeof payload.roomId === 'string' ? payload.roomId : null;
      if (roomId && joinedRooms.has(roomId)) {
        socket.to(roomChannel(roomId)).emit('typing:update', {
          roomId,
          username: currentUser,
          isTyping: true
        });
        return;
      }
      socket.broadcast.emit('typing:update', {
        username: currentUser,
        isTyping: true
      });
    });

    socket.on('typing:stop', (payload) => {
      if (!currentUser) return;
      const roomId = payload && typeof payload.roomId === 'string' ? payload.roomId : null;
      if (roomId && joinedRooms.has(roomId)) {
        socket.to(roomChannel(roomId)).emit('typing:update', {
          roomId,
          username: currentUser,
          isTyping: false
        });
        return;
      }
      socket.broadcast.emit('typing:update', {
        username: currentUser,
        isTyping: false
      });
    });

    registerRoomHandlers({
      socket,
      io,
      db,
      logger,
      userSockets,
      roomPresence,
      limiters,
      getCurrentUser: () => currentUser,
      joinedRooms
    });

    socket.on('disconnect', () => {
      detachCurrentUser(socket, currentUser, joinedRooms, true);
      currentUser = null;
    });
  });

  return { app, server, io, userSockets, roomPresence, allowedOrigins };
}

module.exports = {
  createChatServer,
  DEFAULT_ASSET_SPECS
};
