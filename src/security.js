const crypto = require('node:crypto');

const DEFAULT_PRODUCTION_ORIGINS = ['https://orbitchat-alpha.vercel.app'];
const DEFAULT_DEV_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'];

function generateSecretToken() {
  return `key_${crypto.randomBytes(24).toString('hex')}`;
}

function generateInviteCode() {
  return `orb_${crypto.randomBytes(18).toString('base64url')}`;
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Burn a constant-time comparison on equal-length dummy buffers to avoid length timing leaks
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyStoredToken(providedRaw, storedHash, legacyPlaintext = null) {
  if (typeof providedRaw !== 'string') return { match: false, needsMigration: false };
  const trimmed = providedRaw.trim();
  if (!trimmed) return { match: false, needsMigration: false };

  const candidateHash = hashToken(trimmed);
  if (typeof storedHash === 'string' && storedHash.length === 64) {
    return {
      match: safeEqualHex(candidateHash, storedHash),
      needsMigration: false
    };
  }

  if (typeof legacyPlaintext === 'string' && legacyPlaintext.length > 0) {
    const legacyHash = hashToken(legacyPlaintext.trim());
    const match = safeEqualHex(candidateHash, legacyHash);
    return { match, needsMigration: match };
  }

  return { match: false, needsMigration: false };
}

/**
 * Bounded sliding-window rate limiter with temporary cooldown lockout.
 */
function createRateLimiter({
  windowMs = 60_000,
  maxAttempts = 10,
  cooldownMs = 120_000,
  maxKeys = 10_000,
  nowFn = () => Date.now()
} = {}) {
  const buckets = new Map();

  function getOrCreate(key, now) {
    let entry = buckets.get(key);
    if (!entry) {
      if (buckets.size >= maxKeys) {
        const oldestKey = buckets.keys().next().value;
        buckets.delete(oldestKey);
      }
      entry = { count: 0, windowStart: now, blockedUntil: 0 };
      buckets.set(key, entry);
    }
    if (entry.blockedUntil > 0 && now >= entry.blockedUntil) {
      entry.blockedUntil = 0;
      entry.count = 0;
      entry.windowStart = now;
    } else if (now - entry.windowStart >= windowMs) {
      entry.count = 0;
      entry.windowStart = now;
    }
    return entry;
  }

  function check(key) {
    const now = nowFn();
    const entry = buckets.get(key);
    if (!entry) return { allowed: true, retryAfterSec: 0 };
    if (entry.blockedUntil > now) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000))
      };
    }
    if (now - entry.windowStart >= windowMs) {
      entry.count = 0;
      entry.windowStart = now;
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  function consume(key) {
    const now = nowFn();
    const entry = getOrCreate(key, now);
    if (entry.blockedUntil > now) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000))
      };
    }
    entry.count += 1;
    if (entry.count >= maxAttempts) {
      entry.blockedUntil = now + cooldownMs;
      if (entry.count > maxAttempts) {
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil(cooldownMs / 1000))
        };
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  function reset(key) {
    buckets.delete(key);
  }

  return { check, consume, reset };
}

function normalizeOrigin(origin) {
  if (typeof origin !== 'string') return '';
  return origin.trim().replace(/\/+$/, '').toLowerCase();
}

function getAllowedOrigins(explicitOrigins = null) {
  const allow = new Set();
  const list = Array.isArray(explicitOrigins) ? explicitOrigins : DEFAULT_PRODUCTION_ORIGINS;
  for (const item of list) {
    const norm = normalizeOrigin(item);
    if (norm) allow.add(norm);
  }

  if (process.env.ALLOWED_ORIGINS) {
    for (const part of process.env.ALLOWED_ORIGINS.split(',')) {
      const norm = normalizeOrigin(part);
      if (norm) allow.add(norm);
    }
  }

  if (process.env.VERCEL_URL) {
    allow.add(normalizeOrigin(`https://${process.env.VERCEL_URL}`));
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    allow.add(normalizeOrigin(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`));
  }

  const isProd = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
  if (!isProd && !Array.isArray(explicitOrigins)) {
    for (const dev of DEFAULT_DEV_ORIGINS) {
      allow.add(normalizeOrigin(dev));
    }
  }

  return allow;
}

function isOriginAllowed(origin, allowedSet) {
  if (!origin) return true; // Same-origin/non-browser requests without Origin header
  const norm = normalizeOrigin(origin);
  if (!norm) return false;
  return allowedSet.has(norm);
}

function getClientIp(reqOrSocket) {
  const headers = reqOrSocket?.handshake?.headers || reqOrSocket?.headers || {};
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return (
    reqOrSocket?.handshake?.address ||
    reqOrSocket?.ip ||
    reqOrSocket?.socket?.remoteAddress ||
    'unknown'
  );
}

module.exports = {
  generateSecretToken,
  generateInviteCode,
  hashToken,
  safeEqualHex,
  verifyStoredToken,
  createRateLimiter,
  getAllowedOrigins,
  isOriginAllowed,
  getClientIp
};
