const express = require('express');
const { createChatServer } = require('./src/chat-server');
const { logger } = require('./src/logger');

const PORT = process.env.PORT || 3000;
const { server } = createChatServer({ express });

server.listen(PORT, '0.0.0.0', () => {
  logger.info('server_started', { url: `http://localhost:${PORT}`, port: Number(PORT) });
});
