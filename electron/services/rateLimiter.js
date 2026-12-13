const crypto = require('node:crypto');
const Redis = require('ioredis');

const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS = 600;
const SYNC_PUSH_MAX_REQUESTS = 120;
const ACTION_WINDOW_MS = 40 * 1000;
const ACTION_MAX_REQUESTS = 5;
const MAX_CONCURRENT_REQUESTS = 50;
const MAX_MEMORY_KEYS = 20000;
const MAX_MEMORY_ACTION_KEYS = 10000;
const PREFIX = 'rl';
// The till repeats these with every customer; 5 per 40s would stop a busy cashier mid-queue.
// Sync batches also push up to 16 tables sequentially, so /api/sync/push uses checkSyncRateLimit instead.
const HIGH_VOLUME_ACTIONS = new Set([
  'sales:create',
  'sales:updateKitchenOrderStatus',
  'tables:openTab',
  'mobileScanner:ackScan',
  'POST /api/sales/create',
  'POST /api/sales/kitchen-orders/status',
  'POST /api/sync/push',
]);
const memoryStore = new Map();
const actionMemoryStore = new Map();
let activeRequests = 0;

const ACTION_LIMIT_SCRIPT = `
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  local maximum = tonumber(ARGV[3])
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
  local count = redis.call('ZCARD', key)
  if count >= maximum then
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    return {0, math.max(1, tonumber(oldest[2]) + window - now)}
  end
  redis.call('ZADD', key, now, ARGV[4])
  redis.call('PEXPIRE', key, window)
  return {1, 0}
`;

setInterval(() => {
  const now = Date.now();
  for (const [key, record] of memoryStore) {
    if (now > record.resetTime) memoryStore.delete(key);
  }
  for (const [key, timestamps] of actionMemoryStore) {
    const active = timestamps.filter((timestamp) => now - timestamp < ACTION_WINDOW_MS);
    if (active.length) actionMemoryStore.set(key, active);
    else actionMemoryStore.delete(key);
  }
}, 60 * 1000).unref();

function checkMemoryRateLimitWithInfo(key, { max = MAX_REQUESTS, windowMs = WINDOW_MS } = {}, now = Date.now()) {
  const record = memoryStore.get(key);
  if (!record || now > record.resetTime) {
    if (!memoryStore.has(key) && memoryStore.size >= MAX_MEMORY_KEYS) {
      const oldestKey = memoryStore.keys().next().value;
      if (oldestKey !== undefined) memoryStore.delete(oldestKey);
    }
    const resetTime = now + windowMs;
    memoryStore.set(key, { count: 1, resetTime });
    return {
      allowed: true,
      limit: max,
      remaining: Math.max(0, max - 1),
      resetMs: windowMs,
    };
  }
  record.count += 1;
  return {
    allowed: record.count <= max,
    limit: max,
    remaining: Math.max(0, max - record.count),
    resetMs: Math.max(1, record.resetTime - now),
  };
}

function checkMemoryRateLimit(key) {
  return checkMemoryRateLimitWithInfo(key).allowed;
}

function checkMemoryActionRateLimit(key, now = Date.now()) {
  const timestamps = (actionMemoryStore.get(key) || [])
    .filter((timestamp) => now - timestamp < ACTION_WINDOW_MS);
  if (timestamps.length >= ACTION_MAX_REQUESTS) {
    actionMemoryStore.set(key, timestamps);
    return {
      allowed: false,
      retryAfterMs: Math.max(1, timestamps[0] + ACTION_WINDOW_MS - now),
    };
  }
  if (!actionMemoryStore.has(key) && actionMemoryStore.size >= MAX_MEMORY_ACTION_KEYS) {
    const oldestKey = actionMemoryStore.keys().next().value;
    if (oldestKey !== undefined) actionMemoryStore.delete(oldestKey);
  }
  timestamps.push(now);
  actionMemoryStore.set(key, timestamps);
  return { allowed: true, retryAfterMs: 0 };
}

let redis = null;
let redisAvailable = false;

try {
  redis = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 500,
    lazyConnect: true,
    retryStrategy: (times) => {
      if (times > 2) {
        redisAvailable = false;
        return null;
      }
      return 10000;
    },
  });

  redis.on('connect', () => {
    redisAvailable = true;
  });
  redis.on('error', () => {
    redisAvailable = false;
  });
  redis.connect().then(() => {
    redisAvailable = true;
  }).catch(() => {
    redisAvailable = false;
  });
} catch {
  redisAvailable = false;
}

async function checkRateLimit(key) {
  if (!redisAvailable || !redis) return checkMemoryRateLimit(key);

  try {
    const redisKey = `${PREFIX}:${key}`;
    const ttlSec = Math.ceil(WINDOW_MS / 1000);
    const current = await redis.incr(redisKey);
    if (current === 1) await redis.expire(redisKey, ttlSec);
    return current <= MAX_REQUESTS;
  } catch {
    redisAvailable = false;
    return checkMemoryRateLimit(key);
  }
}

async function checkRateLimitWithInfo(key, { max = MAX_REQUESTS, windowMs = WINDOW_MS } = {}) {
  const opts = { max, windowMs };
  if (!redisAvailable || !redis) return checkMemoryRateLimitWithInfo(key, opts);

  try {
    const redisKey = `${PREFIX}:${key}`;
    const ttlSec = Math.max(1, Math.ceil(windowMs / 1000));
    const current = await redis.incr(redisKey);
    let resetMs = windowMs;
    if (current === 1) {
      await redis.expire(redisKey, ttlSec);
    } else if (typeof redis.pttl === 'function') {
      const pttl = Number(await redis.pttl(redisKey));
      if (pttl > 0) resetMs = pttl;
    }
    return {
      allowed: current <= max,
      limit: max,
      remaining: Math.max(0, max - current),
      resetMs,
    };
  } catch {
    redisAvailable = false;
    return checkMemoryRateLimitWithInfo(key, opts);
  }
}

function checkSyncRateLimit(identifier) {
  const digest = crypto.createHash('sha256').update(String(identifier || 'unknown')).digest('hex');
  return checkRateLimitWithInfo(`sync:${digest}`, {
    max: SYNC_PUSH_MAX_REQUESTS,
    windowMs: WINDOW_MS,
  });
}

function applyRateLimitHeaders(res, info) {
  if (!res || !info || typeof res.setHeader !== 'function') return;
  res.setHeader('X-RateLimit-Limit', String(info.limit));
  res.setHeader('X-RateLimit-Remaining', String(info.remaining));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil((Date.now() + info.resetMs) / 1000)));
}

async function checkActionRateLimit(identity, action) {
  const digest = crypto
    .createHash('sha256')
    .update(`${identity}:${action}`)
    .digest('hex');
  const key = `${PREFIX}:action:${digest}`;
  if (!redisAvailable || !redis) return checkMemoryActionRateLimit(key);

  const now = Date.now();
  try {
    const [allowed, retryAfterMs] = await redis.eval(
      ACTION_LIMIT_SCRIPT,
      1,
      key,
      now,
      ACTION_WINDOW_MS,
      ACTION_MAX_REQUESTS,
      `${now}:${crypto.randomUUID()}`
    );
    return { allowed: allowed === 1, retryAfterMs: Number(retryAfterMs) || 0 };
  } catch {
    redisAvailable = false;
    return checkMemoryActionRateLimit(key, now);
  }
}

function normalizeActionPath(route) {
  return String(route || '/')
    .split('?')[0]
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:id');
}

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Client address for rate limiting. X-Forwarded-For is client-controlled, so it is
 * honoured only with trustProxy and only when the request comes from the local
 * load balancer, which overwrites the header with the real peer address.
 */
function getClientIp(req, { trustProxy = false } = {}) {
  const peer = req.socket?.remoteAddress || 'unknown';
  if (!trustProxy || !LOOPBACK_ADDRESSES.has(peer)) return peer;
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || peer;
}

async function checkRequestActionRateLimit(req, userId = null, options = {}) {
  const method = String(req.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return null;
  // The shared-handler bridge limits by channel (reads are POST too).
  if (String(req.url || '').startsWith('/api/ipc/')) return null;
  const identity = userId != null
    ? `user:${userId}`
    : `ip:${getClientIp(req, options)}`;
  const action = `${method} ${normalizeActionPath(req.url)}`;
  if (HIGH_VOLUME_ACTIONS.has(action)) return null;
  return checkActionRateLimit(identity, action);
}

function tryAcquireRequestSlot() {
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) return null;
  activeRequests += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeRequests -= 1;
  };
}

const TRACKING_MISS_LIMIT = 15;
const TRACKING_MISS_WINDOW_MS = 5 * 60 * 1000;
const TRACKING_READ_MAX = 60;
const TRACKING_DECISION_MAX = 10;
const TRACKING_SYNC_MAX = 120;
const trackingMissBlocks = new Map();

async function checkPublicTrackingLimit(namespace, clientIp, kind = 'read') {
  const blockKey = `${namespace}:${clientIp}`;
  const blockedUntil = trackingMissBlocks.get(blockKey) || 0;
  if (blockedUntil > Date.now()) {
    return {
      allowed: false,
      limit: TRACKING_MISS_LIMIT,
      remaining: 0,
      resetMs: Math.max(1000, blockedUntil - Date.now()),
    };
  }
  if (blockedUntil) trackingMissBlocks.delete(blockKey);

  const max = kind === 'decision'
    ? TRACKING_DECISION_MAX
    : kind === 'sync'
      ? TRACKING_SYNC_MAX
      : TRACKING_READ_MAX;
  return checkRateLimitWithInfo(`${namespace}:${kind}:${clientIp}`, { max, windowMs: WINDOW_MS });
}

async function recordPublicTrackingMiss(namespace, clientIp) {
  const res = await checkRateLimitWithInfo(`${namespace}:miss:${clientIp}`, {
    max: TRACKING_MISS_LIMIT,
    windowMs: TRACKING_MISS_WINDOW_MS,
  });
  if (!res.allowed) {
    if (trackingMissBlocks.size >= MAX_MEMORY_KEYS) {
      const oldest = trackingMissBlocks.keys().next().value;
      if (oldest !== undefined) trackingMissBlocks.delete(oldest);
    }
    trackingMissBlocks.set(`${namespace}:${clientIp}`, Date.now() + res.resetMs);
  }
  return res;
}

function sendRateLimitResponse(res, limitInfo, message = 'تم تجاوز الحد المسموح من الطلبات مؤقتًا') {
  applyRateLimitHeaders(res, limitInfo);
  if (limitInfo.allowed) return false;
  res.writeHead(429, {
    'Strict-Transport-Security': 'max-age=31536000',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'Retry-After': String(Math.max(1, Math.ceil(limitInfo.resetMs / 1000))),
  });
  res.end(JSON.stringify({ error: message }));
  return true;
}

function resetTrackingRateLimits() {
  trackingMissBlocks.clear();
  for (const key of memoryStore.keys()) {
    if (key.includes(':miss:') || key.includes(':read:') || key.includes(':decision:') || key.includes(':sync:')) {
      memoryStore.delete(key);
    }
  }
}

module.exports = {
  applyRateLimitHeaders,
  checkRateLimit,
  checkRateLimitWithInfo,
  checkSyncRateLimit,
  checkActionRateLimit,
  checkRequestActionRateLimit,
  checkPublicTrackingLimit,
  recordPublicTrackingMiss,
  sendRateLimitResponse,
  resetTrackingRateLimits,
  getClientIp,
  normalizeActionPath,
  tryAcquireRequestSlot,
  ACTION_MAX_REQUESTS,
  ACTION_WINDOW_MS,
  HIGH_VOLUME_ACTIONS,
  MAX_CONCURRENT_REQUESTS,
  MAX_MEMORY_KEYS,
  MAX_REQUESTS,
  SYNC_PUSH_MAX_REQUESTS,
  WINDOW_MS,
};
