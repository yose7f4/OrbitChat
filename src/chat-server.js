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
  parseAuthPayload,
  parseChatSendPayload,
  parseReactionTogglePayload
} = require('./validation');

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

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST']
    }
  });

  const staticAssets = preloadStaticAssets(publicDir, assetSpecs, logger);

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '16kb' }));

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
    try {
      const parsed = parseAuthPayload(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error });
      }
      const result = await db.claimOrAuthenticateUser(parsed.data.username, parsed.data.token);
      if (!result.success) {
        return res.status(400).json(result);
      }
      return res.json(result);
    } catch (err) {
      logger.error('auth_http_error', { error: err });
      return res.status(500).json({ success: false, error: 'Internal server error' });
    }
  });

  // Track active online users: Map<username, Set<socketId>>
  const userSockets = new Map();
  const getOnlineUsernames = () => Array.from(userSockets.keys());

  io.on('connection', (socket) => {
    let currentUser = null;

    socket.on('auth:login', async (payload) => {
      try {
        const parsed = parseAuthPayload(payload);
        if (!parsed.success) {
          return socket.emit('auth:error', { error: parsed.error });
        }

        const authResult = await db.claimOrAuthenticateUser(
          parsed.data.username,
          parsed.data.token
        );
        if (!authResult.success) {
          return socket.emit('auth:error', { error: authResult.error });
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

        const recentMessages = await db.getRecentMessages(100);

        socket.emit('auth:success', {
          username: currentUser,
          token: authResult.token,
          isNew: authResult.isNew,
          recentMessages,
          onlineUsers: getOnlineUsernames()
        });

        socket.broadcast.emit('presence:update', {
          onlineUsers: getOnlineUsernames()
        });
      } catch (err) {
        logger.error('socket_auth_error', { error: err });
        socket.emit('auth:error', { error: 'Authentication failed due to server error.' });
      }
    });

    socket.on('chat:send', async (payload) => {
      if (!currentUser) {
        return socket.emit('chat:error', { error: 'You are not logged in.' });
      }

      const parsed = parseChatSendPayload(payload);
      if (!parsed.success) {
        logger.warn('socket_chat_invalid_payload', { user: currentUser, error: parsed.error });
        return;
      }

      const savedMsg = await db.saveMessage(currentUser, parsed.data.text, parsed.data.replyTo);
      if (savedMsg) {
        if (parsed.data.clientMsgId) {
          savedMsg.clientMsgId = parsed.data.clientMsgId;
        }
        io.emit('chat:message', savedMsg);
      }
    });

    socket.on('reaction:toggle', async (payload) => {
      if (!currentUser) return;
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
      }
    });

    socket.on('typing:start', () => {
      if (!currentUser) return;
      socket.broadcast.emit('typing:update', {
        username: currentUser,
        isTyping: true
      });
    });

    socket.on('typing:stop', () => {
      if (!currentUser) return;
      socket.broadcast.emit('typing:update', {
        username: currentUser,
        isTyping: false
      });
    });

    socket.on('disconnect', () => {
      if (!currentUser) return;

      const set = userSockets.get(currentUser);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) {
          userSockets.delete(currentUser);
          socket.broadcast.emit('chat:system', {
            text: `${currentUser} left the chat.`,
            timestamp: Date.now()
          });
          io.emit('presence:update', {
            onlineUsers: getOnlineUsernames()
          });
          socket.broadcast.emit('typing:update', {
            username: currentUser,
            isTyping: false
          });
        }
      }
    });
  });

  return { app, server, io, userSockets };
}

module.exports = {
  createChatServer,
  DEFAULT_ASSET_SPECS
};
