const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

function resolveThreshold(level) {
  const normalized = String(level || process.env.LOG_LEVEL || 'info').toLowerCase();
  return Object.hasOwn(LEVELS, normalized) ? LEVELS[normalized] : LEVELS.info;
}

function serializeError(err) {
  if (!err || typeof err !== 'object') return err;
  return {
    name: err.name,
    message: err.message,
    code: err.code
  };
}

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  const clean = {};
  for (const [key, value] of Object.entries(meta)) {
    clean[key] = value instanceof Error ? serializeError(value) : value;
  }
  return clean;
}

/**
 * Creates a lightweight structured JSON logger.
 * @param {{ service?: string, level?: string, stream?: { write: (s: string) => void } }} options
 */
function createLogger(options = {}) {
  const service = options.service || 'orbitchat';
  const stream = options.stream || process.stdout;
  const threshold = resolveThreshold(options.level);

  function log(level, event, meta) {
    if (LEVELS[level] < threshold) return;
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service,
      event
    };
    const cleanMeta = sanitizeMeta(meta);
    if (cleanMeta) {
      entry.meta = cleanMeta;
    }
    const line = `${JSON.stringify(entry)}\n`;
    if (level === 'error' && !options.stream) {
      process.stderr.write(line);
      return;
    }
    stream.write(line);
  }

  return {
    debug: (event, meta) => log('debug', event, meta),
    info: (event, meta) => log('info', event, meta),
    warn: (event, meta) => log('warn', event, meta),
    error: (event, meta) => log('error', event, meta)
  };
}

const defaultLogger = createLogger();

module.exports = {
  createLogger,
  logger: defaultLogger
};
