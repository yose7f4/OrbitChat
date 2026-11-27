const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const express = require('express');
const { Server } = require('socket.io');
const { claimOrAuthenticateUser, saveMessage, toggleReaction, getRecentMessages } = require('./db');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// Pre-compress static assets into memory for instant, low-bandwidth delivery
const STATIC_ASSETS = new Map();
const ASSET_SPECS = [
  { route: '/', file: 'index.html', type: 'text/html; charset=utf-8' },
  { route: '/index.html', file: 'index.html', type: 'text/html; charset=utf-8' },
  { route: '/style.css', file: 'style.css', type: 'text/css; charset=utf-8' },
  { route: '/client.js', file: 'client.js', type: 'application/javascript; charset=utf-8' },
  { route: '/blackhole-bg.js', file: 'blackhole-bg.js', type: 'application/javascript; charset=utf-8' }
];

for (const spec of ASSET_SPECS) {
  try {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, spec.file));
    const etag = `W/"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`;
    STATIC_ASSETS.set(spec.route, {
      type: spec.type,
      etag,
      raw,
      gzip: zlib.gzipSync(raw, { level: 6 }),
      br: zlib.brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
      })
    });
  } catch (err) {
    console.warn(`Static preload skipped for ${spec.file}:`, err.message);
  }
}

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.get(Array.from(STATIC_ASSETS.keys()), (req, res, next) => {
  const asset = STATIC_ASSETS.get(req.path);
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

app.use(express.static(PUBLIC_DIR, { maxAge: '5m', etag: true }));

// REST endpoint for initial claim & authentication check
app.post('/api/auth', async (req, res) => {
  try {
    const { username, token } = req.body || {};
    const result = await claimOrAuthenticateUser(username, token);
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('Auth error:', err);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Track active online users: Map<username, Set<socketId>>
const userSockets = new Map();

function getOnlineUsernames() {
  return Array.from(userSockets.keys());
}

io.on('connection', (socket) => {
  let currentUser = null;

  // Handle client authentication via socket
  socket.on('auth:login', async ({ username, token }) => {
    try {
      const authResult = await claimOrAuthenticateUser(username, token);
      if (!authResult.success) {
        return socket.emit('auth:error', { error: authResult.error });
      }

      currentUser = authResult.username;
      socket.data.username = currentUser;

      // Register socket connection for presence
      if (!userSockets.has(currentUser)) {
        userSockets.set(currentUser, new Set());
        // Announce new arrival to everyone else
        socket.broadcast.emit('chat:system', {
          text: `${currentUser} joined the chat.`,
          timestamp: Date.now()
        });
      }
      userSockets.get(currentUser).add(socket.id);

      const recentMessages = await getRecentMessages(100);

      // Send success state back to authenticated client
      socket.emit('auth:success', {
        username: currentUser,
        token: authResult.token,
        isNew: authResult.isNew,
        recentMessages,
        onlineUsers: getOnlineUsernames()
      });

      // Broadcast updated presence list to other clients (connecting client already got it)
      socket.broadcast.emit('presence:update', {
        onlineUsers: getOnlineUsernames()
      });
    } catch (err) {
      console.error('Socket auth error:', err);
      socket.emit('auth:error', { error: 'Authentication failed due to server error.' });
    }
  });

  // Handle incoming message (with optional replyTo)
  socket.on('chat:send', async (payload) => {
    if (!currentUser) {
      return socket.emit('chat:error', { error: 'You are not logged in.' });
    }

    const { text, clientMsgId, replyTo } = payload || {};
    const savedMsg = await saveMessage(currentUser, text, replyTo);
    if (savedMsg) {
      if (typeof clientMsgId === 'string' && clientMsgId.length > 0 && clientMsgId.length <= 64) {
        savedMsg.clientMsgId = clientMsgId;
      }
      io.emit('chat:message', savedMsg);
    }
  });

  // Handle emoji reaction toggle
  socket.on('reaction:toggle', async (payload) => {
    if (!currentUser) return;
    const { messageId, emoji } = payload || {};
    const res = await toggleReaction(messageId, currentUser, emoji);
    if (res) {
      io.emit('reaction:update', {
        messageId: res.messageId,
        reactions: res.reactions
      });
    }
  });

  // Handle typing status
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

  // Disconnection cleanup
  socket.on('disconnect', () => {
    if (!currentUser) return;

    const set = userSockets.get(currentUser);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        userSockets.delete(currentUser);
        // Announce departure and update presence
        socket.broadcast.emit('chat:system', {
          text: `${currentUser} left the chat.`,
          timestamp: Date.now()
        });
        io.emit('presence:update', {
          onlineUsers: getOnlineUsernames()
        });
        // Clear typing indicator for user
        socket.broadcast.emit('typing:update', {
          username: currentUser,
          isTyping: false
        });
      }
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Chat application running at http://localhost:${PORT}`);
});
