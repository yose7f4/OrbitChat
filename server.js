const { createChatServer } = require('./src/app');
const { logger } = require('./src/logger');

const PORT = process.env.PORT || 3000;
const { app, server, io } = createChatServer();

if (require.main === module || process.env.VERCEL) {
  server.listen(PORT, '0.0.0.0', () => {
    logger.info('server_started', { url: `http://localhost:${PORT}`, port: Number(PORT) });
  });
}

module.exports = { app, server, io };
