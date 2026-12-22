const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

const SENSITIVE_KEY_RE = /token|secret|key|password|authorization|invite|cookie/i;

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

function sanitizeValue(value, depth = 0) {
  if (depth > 4) return '[Truncated]';
  if (value instanceof Error) return serializeError(value);
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [key, entry] of Object.entries(value)) {
      clean[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : sanitizeValue(entry, depth + 1);
    }
    return clean;
  }
  return value;
}

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  return sanitizeValue(meta, 0);
}

/**
 * Creates a lightweight structured JSON logger that automatically redacts secrets.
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
