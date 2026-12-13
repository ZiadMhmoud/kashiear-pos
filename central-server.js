/**
 * Kashiear / FOX.CLOUD POS - Enterprise Central Backend API Server
 * Native High-Performance Node.js Engine with Read/Write Splitting
 */

const http = require('node:http');
const https = require('node:https');
const url = require('node:url');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { hashPassword } = require('./electron/security/passwordHash');
const { applyCorsPolicy } = require('./electron/security/corsPolicy');
const { applySecurityHeaders } = require('./electron/security/securityHeaders');
const { sanitizeInputValue } = require('./electron/security/inputSanitizer');
const { verifyCsrfRequest, generateCsrfToken } = require('./electron/security/csrfProtection');
const { checkAppVersion } = require('./electron/security/appVersionGate');
const {
  isLoopbackHost,
  isHttpsRequest,
  setSecureCookie,
  clearSecureCookie,
  parseCookies,
} = require('./electron/security/cookiePolicy');
const { parseJsonBody, sendCompressedJSON } = require('./electron/utils/httpCompression');
const { LanEventBroadcaster } = require('./electron/services/realtime/LanEventBroadcaster');

const { writePool, queryWrite, queryRead, checkHealth, ensureDatabaseReady, closePools } = require('./electron/database/dbPool');
const { personalProfileSchema, reviewSchema } = require('./electron/validators/schema');
const { COURT_TYPES, validateCourtInput, isCourtId } = require('./electron/validators/courts');
const {
  createCentralSale,
  getCentralKitchenOrders,
  updateCentralKitchenOrderStatus,
  createCentralProduct,
  PosError,
} = require('./electron/services/centralPos.service');
const syncIngest = require('./electron/services/syncIngest.service');
const mobileReports = require('./electron/services/mobileReports.service');
const centralWebhooks = require('./electron/services/centralWebhooks.service');
const centralTracking = require('./electron/services/centralTracking.service');
const { createCentralQueues } = require('./electron/services/centralQueues.service');
const {
  parseWithZod,
  validateCentralEnv,
  loginBodySchema,
  centralUserCreateSchema,
  centralBranchCreateSchema,
  centralSyncDeviceCreateSchema,
  centralSyncDeviceSubscriptionSchema,
  centralIdBodySchema,
  centralSettingsBodySchema,
  centralWebhookCreateSchema,
  centralWebhookUpdateSchema,
  centralKitchenStatusSchema,
  centralSaleCreateSchema,
} = require('./electron/validators/zod');

// Parse command line arguments for port and instance ID
const args = process.argv.slice(2);
let argPort = null;
let argInstance = null;
for (const a of args) {
  if (a.startsWith('--port=')) argPort = Number(a.split('=')[1]);
  if (a.startsWith('--instance=')) argInstance = a.split('=')[1];
}

const PORT = argPort || Number(process.env.PORT) || 5000;
// Nodes sit behind load-balancer.js on the same machine; set CENTRAL_BIND_HOST to expose a node directly.
const BIND_HOST = process.env.CENTRAL_BIND_HOST || '127.0.0.1';
// Short-lived tokens; the desktop client refreshes them periodically via /api/auth/refresh.
const TOKEN_TTL = process.env.CENTRAL_TOKEN_TTL || '8h';
const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));
const INSTANCE_ID = argInstance || process.env.INSTANCE_ID || `api-node-${PORT}`;

// Enforce strong JWT_SECRET: Reject hardcoded fallbacks and insecure default secrets
const INSECURE_DEFAULT_SECRETS = new Set([
  'oonyx_super_master_secret_2026',
  'secret',
  'jwt_secret',
  '123456',
  'admin123',
  'changeme',
]);

let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || !JWT_SECRET.trim() || INSECURE_DEFAULT_SECRETS.has(JWT_SECRET.trim())) {
  if (process.env.NODE_ENV === 'production') {
    console.error('❌ [FATAL SECURITY ERROR]: A strong, non-default JWT_SECRET must be explicitly defined in environment variables for production!');
    process.exit(1);
  }
  // Generate a cryptographically secure random key for development/ephemeral session
  JWT_SECRET = crypto.randomBytes(64).toString('hex');
  console.warn('⚠️ [SECURITY WARNING]: JWT_SECRET was missing or set to an insecure default. Generated an ephemeral secure random secret.');
}

const serverStartTime = Date.now();
let totalRequestsHandled = 0;

// Helper: send compact/gzipped JSON response
function sendJSON(res, statusCode, data) {
  sendCompressedJSON(res, statusCode, data, {
    'X-Instance-ID': INSTANCE_ID,
    'X-Server-Port': String(PORT),
  });
}

// Helper: parse JSON request body (supports gzip/deflate, default 2MB limit)
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MegaBytes
function parseBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  return parseJsonBody(req, maxBytes);
}

const SESSION_COOKIE_NAME = 'fox_session';
const revokedTokenIds = new Map();
const CENTRAL_LOGIN_LOCKOUT_MAX = 5;
const CENTRAL_LOGIN_LOCKOUT_STEPS_MIN = [1, 5, 15];
const centralLoginAttempts = new Map();
let revokedSchemaReady = false;

function passwordStamp(user) {
  return crypto.createHash('sha256').update(String(user?.password_hash || '')).digest('hex').slice(0, 16);
}

async function ensureRevokedTokensSchema() {
  if (revokedSchemaReady) return;
  try {
    await queryWrite(`
      CREATE TABLE IF NOT EXISTS central_revoked_tokens (
        jti TEXT PRIMARY KEY,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    revokedSchemaReady = true;
  } catch {
    // Graceful fallback when running against mock DB pools in unit tests
  }
}

async function persistRevokedToken(jti, expMs) {
  try {
    await ensureRevokedTokensSchema();
    await queryWrite(
      `INSERT INTO central_revoked_tokens (jti, expires_at)
       VALUES ($1, TO_TIMESTAMP($2 / 1000.0))
       ON CONFLICT (jti) DO NOTHING`,
      [jti, expMs]
    );
  } catch {
    // In-memory blacklist remains active when DB is mocked/unavailable
  }
}

async function isCentralTokenRevokedDb(jti) {
  if (!jti) return false;
  if (revokedTokenIds.has(jti)) return true;
  try {
    const res = await queryRead(
      `SELECT jti FROM central_revoked_tokens
       WHERE jti = $1 AND expires_at > CURRENT_TIMESTAMP
       LIMIT 1`,
      [jti]
    );
    if (res?.rows?.[0]?.jti === jti) {
      revokedTokenIds.set(jti, Date.now() + 8 * 3600 * 1000);
      return true;
    }
  } catch {
    // Fallback to in-memory revocation map if table does not exist yet
  }
  return false;
}

function getCentralLoginLockout(usernameKey) {
  const entry = centralLoginAttempts.get(usernameKey);
  if (entry?.lockoutUntil && Date.now() < entry.lockoutUntil) {
    return entry.lockoutUntil - Date.now();
  }
  return 0;
}

function recordCentralFailedLogin(usernameKey) {
  if (!usernameKey) return 0;
  const entry = centralLoginAttempts.get(usernameKey) || { count: 0, lockoutUntil: 0, strikes: 0 };
  entry.count += 1;
  if (entry.count >= CENTRAL_LOGIN_LOCKOUT_MAX) {
    const minutes = CENTRAL_LOGIN_LOCKOUT_STEPS_MIN[Math.min(entry.strikes || 0, CENTRAL_LOGIN_LOCKOUT_STEPS_MIN.length - 1)];
    const durationMs = minutes * 60 * 1000;
    entry.lockoutUntil = Date.now() + durationMs;
    entry.strikes = (entry.strikes || 0) + 1;
    entry.count = 0;
    centralLoginAttempts.set(usernameKey, entry);
    console.warn(`[SECURITY] Account lockout triggered for central login (${usernameKey}) strike=${entry.strikes} minutes=${minutes}`);
    return durationMs;
  }
  centralLoginAttempts.set(usernameKey, entry);
  return 0;
}

function clearCentralFailedLogin(usernameKey) {
  centralLoginAttempts.delete(usernameKey);
}

function readAuthToken(req) {
  const authHeader = req?.headers?.['authorization'];
  if (authHeader) {
    const parts = String(authHeader).split(' ');
    if (parts.length === 2 && parts[0] === 'Bearer' && parts[1]) {
      return parts[1].trim();
    }
  }
  if (process.env.NODE_ENV === 'production' && !isHttpsRequest(req)) {
    return null;
  }
  const cookies = parseCookies(req);
  return cookies[SESSION_COOKIE_NAME] || null;
}

function revokeCentralToken(tokenOrDecoded) {
  try {
    const decoded = typeof tokenOrDecoded === 'string'
      ? jwt.decode(tokenOrDecoded)
      : tokenOrDecoded;
    if (!decoded?.jti) return Promise.resolve();
    const expMs = decoded.exp ? decoded.exp * 1000 : Date.now() + 8 * 3600 * 1000;
    revokedTokenIds.set(decoded.jti, expMs);
    const ttlMs = expMs - Date.now();
    if (ttlMs > 0) {
      const timer = setTimeout(() => revokedTokenIds.delete(decoded.jti), ttlMs);
      timer.unref?.();
    }
    return persistRevokedToken(decoded.jti, expMs).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

function signCentralToken(user) {
  const payload = {
    id: user.id,
    username: user.username,
    role: user.role,
    branch_id: user.branch_id,
    jti: crypto.randomUUID(),
  };
  if (user?.password_hash) {
    payload.pwv = passwordStamp(user);
  }
  return jwt.sign(
    payload,
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: TOKEN_TTL }
  );
}

function setSessionCookie(res, token, req) {
  const decoded = jwt.decode(token);
  const maxAge = decoded?.exp ? Math.max(60, decoded.exp - Math.floor(Date.now() / 1000)) : 8 * 3600;
  setSecureCookie(res, req, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Strict',
    priority: 'High',
    maxAge,
  });
}

function clearSessionCookie(res, req) {
  clearSecureCookie(res, req, SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'Strict',
  });
  clearSecureCookie(res, req, 'XSRF-TOKEN', {
    httpOnly: false,
    sameSite: 'Strict',
  });
}

function isBrowserSessionRequest(req, body) {
  if (body?.useCookie === true) return true;
  const origin = req?.headers?.origin;
  if (origin && origin !== 'null') return true;
  const fetchMode = String(req?.headers?.['sec-fetch-mode'] || '').toLowerCase();
  return fetchMode === 'cors' || fetchMode === 'same-origin';
}

// Helper: JWT authentication & Role verification (supports Bearer header and HttpOnly cookie)
function authenticate(req) {
  const token = readAuthToken(req);
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (decoded?.jti && revokedTokenIds.has(decoded.jti)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

// Enterprise Sector Profiles Registry
const ENTERPRISE_PROFILES = [
  { key: 'retail', name: '🛍️ تجزئة وملابس (Retail & Apparel)', modules: ['pos', 'inventory', 'crm', 'reports', 'settings'] },
  { key: 'subscriptions_gym', name: '🏋️ جيم واشتراكات (Gym & Subscriptions)', modules: ['subscriptions', 'pos', 'crm', 'reports', 'settings'] },
  { key: 'grocery', name: '🛒 سوبرماركت وبقالة (Grocery & Supermarket)', modules: ['pos', 'inventory', 'purchases', 'reports', 'settings'] },
];

const {
  applyRateLimitHeaders,
  checkActionRateLimit,
  checkRateLimitWithInfo,
  checkRequestActionRateLimit,
  checkSyncRateLimit,
  getClientIp,
  tryAcquireRequestSlot,
} = require('./electron/services/rateLimiter');
let profileSchemaMigration = null;
let reviewsSchemaMigration = null;
let posSchemaMigration = null;
let courtsSchemaMigration = null;

async function ensurePosSchema() {
  if (!posSchemaMigration) {
    const schemaPath = path.join(__dirname, 'electron', 'database', 'postgres-pos-schema.sql');
    posSchemaMigration = writePool.query(fs.readFileSync(schemaPath, 'utf8')).catch((error) => {
      posSchemaMigration = null;
      throw error;
    });
  }
  await posSchemaMigration;
}

async function ensureProfileSchema() {
  if (!profileSchemaMigration) {
    profileSchemaMigration = queryWrite(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS gender TEXT CHECK(gender IS NULL OR gender IN ('male', 'female', 'prefer_not_to_say')),
        ADD COLUMN IF NOT EXISTS date_of_birth DATE,
        ADD COLUMN IF NOT EXISTS country TEXT,
        ADD COLUMN IF NOT EXISTS city TEXT,
        ADD COLUMN IF NOT EXISTS address TEXT,
        ADD COLUMN IF NOT EXISTS first_name TEXT,
        ADD COLUMN IF NOT EXISTS last_name TEXT,
        ADD COLUMN IF NOT EXISTS full_name TEXT,
        ADD COLUMN IF NOT EXISTS email TEXT,
        ADD COLUMN IF NOT EXISTS phone TEXT
    `).catch((error) => {
      profileSchemaMigration = null;
      throw error;
    });
  }
  await profileSchemaMigration;
}

async function ensureReviewsSchema() {
  if (!reviewsSchemaMigration) {
    reviewsSchemaMigration = queryWrite(`
      CREATE TABLE IF NOT EXISTS reviews (
        tenant_id TEXT NOT NULL,
        user_id BIGINT NOT NULL,
        rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
        tags JSONB NOT NULL DEFAULT '[]'::jsonb,
        comment TEXT,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'approved', 'hidden')),
        sector TEXT,
        app_version TEXT,
        consent BOOLEAN NOT NULL DEFAULT FALSE,
        business_name TEXT,
        business_logo TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (tenant_id, user_id),
        CHECK (comment IS NULL OR (char_length(comment) = 0 OR char_length(comment) >= 20)),
        CHECK (consent OR (business_name IS NULL AND business_logo IS NULL))
      )
    `).catch((error) => {
      reviewsSchemaMigration = null;
      throw error;
    });
  }
  await reviewsSchemaMigration;
}

async function ensureCourtsSchema() {
  if (!courtsSchemaMigration) {
    courtsSchemaMigration = writePool.query(`
      CREATE TABLE IF NOT EXISTS courts (
        id UUID PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        court_type TEXT NOT NULL CHECK (court_type IN (
          'first_instance', 'cassation', 'appeals', 'family',
          'criminal', 'commercial', 'labor', 'administrative'
        )),
        specialization TEXT,
        notes TEXT,
        phone TEXT,
        city TEXT,
        address TEXT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_courts_tenant_name_active
        ON courts (tenant_id, LOWER(name)) WHERE is_active = TRUE;
      CREATE INDEX IF NOT EXISTS idx_courts_tenant_type_active
        ON courts (tenant_id, court_type, is_active);
    `).catch((error) => {
      courtsSchemaMigration = null;
      throw error;
    });
  }
  await courtsSchemaMigration;
}

let syncSchemaMigration = null;
async function ensureSyncSchema() {
  if (!syncSchemaMigration) {
    syncSchemaMigration = ensurePosSchema()
      .then(() => writePool.query(syncIngest.SCHEMA_SQL))
      .catch((error) => {
        syncSchemaMigration = null;
        throw error;
      });
  }
  await syncSchemaMigration;
}

let webhooksSchemaMigration = null;
let trackingSchemaMigration = null;
async function ensureWebhooksSchema() {
  if (!webhooksSchemaMigration) {
    webhooksSchemaMigration = writePool.query(centralWebhooks.SCHEMA_SQL).catch((error) => {
      webhooksSchemaMigration = null;
      throw error;
    });
  }
  await webhooksSchemaMigration;
}

async function ensureTrackingSchema() {
  if (!trackingSchemaMigration) {
    trackingSchemaMigration = writePool.query(centralTracking.SCHEMA_SQL).catch((error) => {
      trackingSchemaMigration = null;
      throw error;
    });
  }
  await trackingSchemaMigration;
}

const centralQueues = createCentralQueues({
  queryWrite,
  queryRead,
  syncIngestService: syncIngest,
  webhooksService: centralWebhooks,
});

const centralBroadcaster = new LanEventBroadcaster({ heartbeatIntervalMs: 15000 });

async function resolveAuthorizedWarehouseId(currentUser, rawHeader, { fallbackToBranchDefault = false } = {}) {
  const hasHeader = rawHeader !== undefined && rawHeader !== null && String(rawHeader).trim() !== '';
  if (hasHeader) {
    const requestedId = Number(rawHeader);
    if (!Number.isSafeInteger(requestedId) || requestedId <= 0) {
      return { ok: false, statusCode: 400, error: 'معرف مخزن الفرع غير صالح' };
    }
    const res = await writePool.query(
      'SELECT id, branch_id FROM warehouses WHERE id = $1 AND is_active = TRUE LIMIT 1',
      [requestedId]
    );
    const warehouse = res.rows[0];
    if (!warehouse) {
      return { ok: false, statusCode: 403, error: 'المخزن المخصص لهذا الجهاز غير نشط أو غير موجود' };
    }
    if (currentUser?.branch_id != null && Number(warehouse.branch_id) !== Number(currentUser.branch_id)) {
      return { ok: false, statusCode: 403, error: 'المخزن المحدد لا يتبع فرع حسابك' };
    }
    return { ok: true, warehouseId: Number(warehouse.id) };
  }

  if (fallbackToBranchDefault && currentUser?.branch_id != null) {
    const defRes = await writePool.query(
      'SELECT id FROM warehouses WHERE branch_id = $1 AND is_active = TRUE AND is_default = TRUE ORDER BY id LIMIT 1',
      [currentUser.branch_id]
    );
    return { ok: true, warehouseId: defRes.rows[0]?.id ? Number(defRes.rows[0].id) : null };
  }

  return { ok: true, warehouseId: null };
}

// Device key + rate limit + subscription check for the sync endpoints. Sends the error itself and returns null.
async function authenticateSyncDevice(req, res, clientIp) {
  const key = syncIngest.readDeviceKey(req);
  if (!key) { sendJSON(res, 401, { error: 'مفتاح مزامنة الجهاز مطلوب' }); return null; }
  const syncLimit = await checkSyncRateLimit(key || clientIp);
  applyRateLimitHeaders(res, syncLimit);
  if (!syncLimit.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(syncLimit.resetMs / 1000))));
    sendJSON(res, 429, {
      error: 'تم تجاوز الحد الأقصى لدفعات المزامنة مؤقتًا. يرجى المحاولة بعد لحظات.',
      retryAfterMs: syncLimit.resetMs,
    });
    return null;
  }
  await ensureSyncSchema();
  const device = await syncIngest.findDevice(queryWrite, key);
  if (!device) { sendJSON(res, 401, { error: 'مفتاح مزامنة الجهاز غير صالح أو تم إلغاؤه' }); return null; }
  // Subscription ended: the shop keeps selling locally and its backlog uploads once it renews.
  if (device.expired) {
    sendJSON(res, 402, { error: 'انتهى اشتراك المزامنة السحابية لهذا الجهاز. جدّد الاشتراك لاستكمال الرفع.' });
    return null;
  }
  return device;
}

async function handleRequest(req, res) {
  const parsedUrl = url.parse(req.url || '/', true);
  if (parsedUrl.query && typeof parsedUrl.query === 'object') {
    parsedUrl.query = sanitizeInputValue(parsedUrl.query);
  }
  const pathname = parsedUrl.pathname || '/';
  const method = String(req.method || 'GET').toUpperCase();

  // Public tracking routes run before CORS; set transport-aware headers here too.
  applySecurityHeaders(res, {
    isHttps: isHttpsRequest(req),
    req,
    contentSecurityPolicy: false,
  });

  if (process.env.NODE_ENV === 'production' && process.env.CENTRAL_REQUIRE_HTTPS === 'true' && !isHttpsRequest(req)) {
    applySecurityHeaders(res, { isHttps: false });
    return sendJSON(res, 426, { error: 'الاتصال المشفّر (HTTPS) مطلوب للوصول إلى الخادم' });
  }

  // Public customer car tracking (/t/:token...) and desktop sync (/api/track/:token...)
  // Handled before POS CORS/CSRF because customers open /t/:token directly from mobile browsers.
  if (pathname.startsWith('/t/') || pathname.startsWith('/api/track/')) {
    const isSseStream = method === 'GET' && /^\/t\/[^/]+\/stream\/?$/.test(pathname);
    const releaseSlot = isSseStream ? null : tryAcquireRequestSlot();
    if (!isSseStream && !releaseSlot) {
      res.setHeader('Retry-After', '1');
      return sendJSON(res, 503, { error: 'الخادم مشغول حاليًا، يرجى المحاولة بعد لحظات' });
    }
    if (releaseSlot) {
      res.once('finish', releaseSlot);
      res.once('close', releaseSlot);
    }
    try {
      const handled = await centralTracking.handleCentralTrackingRequest({
        req, res, pathname, method, queryRead, queryWrite, ensureTrackingSchema,
      });
      if (handled) return;
    } catch (err) {
      console.error('Central Tracking Error:', err);
      return sendJSON(res, 500, { error: 'حدث خطأ غير متوقع في الخادم' });
    }
  }

  if (!applyCorsPolicy(req, res)) {
    return sendJSON(res, 403, { error: 'هذا المصدر غير مسموح له بالاتصال بالخادم' });
  }
  if (req.method === 'OPTIONS') {
    return;
  }

  const outdated = checkAppVersion(req);
  if (outdated) return sendJSON(res, 426, outdated);

  const session = authenticate(req);

  // -------------------------------------------------------------
  // Anti-CSRF Protection
  // -------------------------------------------------------------
  const authHeader = String(req.headers?.authorization || '');
  const hasBearerHeader = /^Bearer\s+\S+/.test(authHeader);
  const hasSessionCookie = Boolean(parseCookies(req)[SESSION_COOKIE_NAME]);
  const csrfResult = verifyCsrfRequest(req, {
    expectedBinding: session?.id ?? '',
    strict: hasSessionCookie && !hasBearerHeader,
  });
  if (!csrfResult.valid) {
    return sendJSON(res, 403, {
      error: csrfResult.message || 'تم رفض الطلب للاشتباه في هجوم CSRF',
      code: csrfResult.code,
    });
  }

  const releaseSlot = tryAcquireRequestSlot();
  if (!releaseSlot) {
    res.setHeader('Retry-After', '1');
    return sendJSON(res, 503, { error: 'الخادم مشغول حاليًا، يرجى المحاولة بعد لحظات' });
  }
  res.once('finish', releaseSlot);
  res.once('close', releaseSlot);

  const actionLimit = await checkRequestActionRateLimit(req, session?.id, { trustProxy: true });
  if (actionLimit && !actionLimit.allowed) {
    res.setHeader('Retry-After', String(Math.ceil(actionLimit.retryAfterMs / 1000)));
    return sendJSON(res, 429, {
      error: 'تم إيقاف هذه العملية مؤقتًا بسبب تكرار المحاولة. يرجى الانتظار قبل إعادة المحاولة.',
      retryAfterMs: actionLimit.retryAfterMs,
    });
  }

  const clientIp = getClientIp(req, { trustProxy: true });
  const globalLimit = await checkRateLimitWithInfo(`central-api:${clientIp}`);
  applyRateLimitHeaders(res, globalLimit);
  if (!globalLimit.allowed) {
    const retrySec = Math.max(1, Math.ceil(globalLimit.resetMs / 1000));
    res.setHeader('Retry-After', String(retrySec));
    return sendJSON(res, 429, {
      error: 'تم تجاوز الحد الأقصى للطلبات. يرجى المحاولة بعد قليل.',
      retryAfterMs: globalLimit.resetMs,
    });
  }

  totalRequestsHandled++;

  try {
    // -------------------------------------------------------------
    // CSRF Token Endpoint
    // -------------------------------------------------------------
    if ((pathname === '/api/csrf-token' || pathname === '/api/auth/csrf-token') && method === 'GET') {
      const token = generateCsrfToken(session?.id ?? '');
      res.setHeader('X-CSRF-Token', token);
      setSecureCookie(res, req, 'XSRF-TOKEN', token, {
        httpOnly: false,
        sameSite: 'Strict',
        maxAge: 24 * 3600,
      });
      return sendJSON(res, 200, { csrfToken: token });
    }

    // -------------------------------------------------------------
    // 1. Health & Server Info
    // -------------------------------------------------------------
    if (pathname === '/api' || pathname === '/api/health') {
      // Public liveness only; database, memory and traffic details are in /api/admin/health.
      const dbHealth = await checkHealth();
      return sendJSON(res, 200, {
        status: dbHealth.primary.status === 'OK' ? 'ONLINE' : 'DEGRADED',
        service: 'FOX.CLOUD Master Central Engine',
      });
    }

    // -------------------------------------------------------------
    // Mobile Web Dashboard App (PWA)
    // -------------------------------------------------------------
    if ((pathname === '/mobile' || pathname === '/mobile/' || pathname === '/mobile/index.html') && method === 'GET') {
      const mobileHtmlPath = path.join(__dirname, 'public', 'mobile.html');
      if (fs.existsSync(mobileHtmlPath)) {
        const nonce = crypto.randomBytes(16).toString('base64');
        const html = fs.readFileSync(mobileHtmlPath, 'utf8').replaceAll('__CSP_NONCE__', nonce);
        const csp = [
          "default-src 'none'",
          `script-src 'nonce-${nonce}'`,
          `style-src 'nonce-${nonce}' https://fonts.googleapis.com`,
          'font-src https://fonts.gstatic.com',
          "connect-src 'self'",
          "img-src 'self' data:",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'",
        ].join('; ');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': csp,
        });
        return res.end(html);
      }
      return sendJSON(res, 404, { error: 'Mobile dashboard not found' });
    }

    // -------------------------------------------------------------
    // 2. Authentication (Login & Logout)
    // -------------------------------------------------------------
    if (pathname === '/api/auth/login' && method === 'POST') {
      const rawBody = await parseBody(req);
      const useCookie = isBrowserSessionRequest(req, rawBody);
      const { username, password } = parseWithZod(loginBodySchema, rawBody);

      const normalizedUsername = String(username).trim().toLowerCase();
      const lockoutMs = getCentralLoginLockout(normalizedUsername);
      if (lockoutMs > 0) {
        const retrySec = Math.max(1, Math.ceil(lockoutMs / 1000));
        res.setHeader('Retry-After', String(retrySec));
        return sendJSON(res, 429, {
          error: `تم قفل الحساب مؤقتًا بسبب كثرة المحاولات الخاطئة. يرجى المحاولة بعد ${retrySec} ثانية.`,
          retryAfterMs: lockoutMs,
        });
      }

      // Per-account limit so rotating client addresses cannot brute-force one user.
      const accountLimit = await checkActionRateLimit(
        `account:${normalizedUsername}`,
        'POST /api/auth/login'
      );
      if (!accountLimit.allowed) {
        res.setHeader('Retry-After', String(Math.ceil(accountLimit.retryAfterMs / 1000)));
        return sendJSON(res, 429, {
          error: 'تم إيقاف تسجيل الدخول لهذا الحساب مؤقتًا بسبب كثرة المحاولات',
          retryAfterMs: accountLimit.retryAfterMs,
        });
      }

      const userRes = await queryRead('SELECT * FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1', [username.trim()]);
      const user = userRes.rows[0];
      // Compare against a dummy hash for unknown users so timing does not reveal them.
      const isMatch = bcrypt.compareSync(String(password), user ? user.password_hash : DUMMY_PASSWORD_HASH);
      if (!user || !isMatch) {
        const triggeredLockoutMs = recordCentralFailedLogin(normalizedUsername);
        if (triggeredLockoutMs > 0) {
          const retrySec = Math.max(1, Math.ceil(triggeredLockoutMs / 1000));
          res.setHeader('Retry-After', String(retrySec));
          return sendJSON(res, 429, {
            error: 'تم تجاوز الحد الأقصى لمحاولات الدخول الخاطئة. تم قفل الحساب مؤقتًا.',
            retryAfterMs: triggeredLockoutMs,
          });
        }
        return sendJSON(res, 401, { error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
      }
      if (!user.is_active) {
        return sendJSON(res, 403, { error: 'هذا الحساب معطل حالياً' });
      }
      clearCentralFailedLogin(normalizedUsername);

      const token = signCentralToken(user);
      const userInfo = { id: user.id, username: user.username, role: user.role, branch_id: user.branch_id };
      if (useCookie) {
        setSessionCookie(res, token, req);
        const csrfToken = generateCsrfToken(user.id);
        res.setHeader('X-CSRF-Token', csrfToken);
        return sendJSON(res, 200, {
          cookieAuth: true,
          csrfToken,
          user: userInfo,
        });
      }

      return sendJSON(res, 200, {
        token,
        user: userInfo,
      });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const rawToken = readAuthToken(req);
      if (rawToken) await revokeCentralToken(rawToken);
      clearSessionCookie(res, req);
      return sendJSON(res, 200, { success: true });
    }

    // -------------------------------------------------------------
    // Cloud sync: a shop desktop pushes its rows with its device key
    // -------------------------------------------------------------
    // Pictures: the desktop uploads each product/employee photo once, by content hash.
    if (pathname === '/api/sync/files' && method === 'POST') {
      const device = await authenticateSyncDevice(req, res, clientIp);
      if (!device) return;
      let file;
      try {
        file = syncIngest.validateFile(await parseBody(req, 4 * 1024 * 1024));
      } catch (error) {
        return sendJSON(res, error.statusCode || 400, { error: error.message });
      }
      return sendJSON(res, 200, await syncIngest.storeFile(queryWrite, device, file));
    }

    // Restore: a replacement device (same branch, new key) reads the lost device's rows and pictures.
    if (pathname === '/api/sync/pull' && method === 'GET') {
      const device = await authenticateSyncDevice(req, res, clientIp);
      if (!device) return;
      const params = new URL(req.url, 'http://localhost').searchParams;
      try {
        const sourceId = await syncIngest.findRestoreSource(queryWrite, device);
        if (!sourceId) return sendJSON(res, 404, { error: 'لا توجد بيانات سابقة لهذا الفرع في السحابة لاسترجاعها' });
        return sendJSON(res, 200, await syncIngest.pullRecords(queryWrite, sourceId, {
          table: params.get('table'),
          after: params.get('after'),
          afterUuid: params.get('after_uuid'),
          limit: params.get('limit'),
        }));
      } catch (error) {
        return sendJSON(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'تعذر قراءة بيانات المزامنة' });
      }
    }

    const deviceFile = /^\/api\/sync\/files\/([0-9a-f]{64})$/.exec(pathname);
    if (deviceFile && method === 'GET') {
      const device = await authenticateSyncDevice(req, res, clientIp);
      if (!device) return;
      const file = await syncIngest.readFile(queryWrite, deviceFile[1], device.branch_id);
      if (!file) return sendJSON(res, 404, { error: 'الملف غير موجود' });
      res.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': file.data.length, 'X-Content-Type-Options': 'nosniff' });
      return res.end(file.data);
    }

    if (pathname === '/api/sync/push' && method === 'POST') {
      const device = await authenticateSyncDevice(req, res, clientIp);
      if (!device) return;
      let records;
      try {
        records = syncIngest.validateBatch(await parseBody(req, 8 * 1024 * 1024));
      } catch (error) {
        return sendJSON(res, error.statusCode || 400, { error: error.message });
      }
      const result = await centralQueues.enqueueSyncBatch(device, records);
      ensureWebhooksSchema()
        .then(() => centralWebhooks.dispatchEvent({
          queryRead,
          queryWrite,
          enqueueWebhook: centralQueues.enqueueWebhookDelivery,
          event: 'sync.pushed',
          payload: {
            device_id: device.id,
            branch_id: device.branch_id,
            records_count: records.length,
            tables: [...new Set(records.map((r) => r.table))],
          },
        }))
        .catch(() => {});
      return sendJSON(res, result.queued ? 202 : 200, result);
    }

    // -------------------------------------------------------------
    // Check Auth for all /api/admin/* and protected routes
    // -------------------------------------------------------------
    // The token only proves identity; role, branch and active state come from the
    // database so a disabled or demoted user loses access immediately.
    let currentUser = authenticate(req);
    if (currentUser?.id) {
      if (await isCentralTokenRevokedDb(currentUser.jti)) {
        currentUser = null;
      } else {
        const liveUser = await queryRead(
          'SELECT id, username, role, branch_id, is_active, password_hash FROM users WHERE id = $1 LIMIT 1',
          [currentUser.id]
        );
        const user = liveUser.rows[0];
        const passwordValid = !user?.password_hash || currentUser.pwv === passwordStamp(user);
        currentUser = user && user.is_active && passwordValid
          ? { id: user.id, username: user.username, role: user.role, branch_id: user.branch_id }
          : null;
      }
    }

    if (pathname === '/api/courts' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensureCourtsSchema();
      const page = Number(parsedUrl.query.page || 1);
      const pageSize = Number(parsedUrl.query.pageSize || 10);
      const status = parsedUrl.query.status || 'active';
      const courtType = parsedUrl.query.courtType || '';
      const search = String(parsedUrl.query.search || '').trim().slice(0, 180);
      if (!Number.isSafeInteger(page) || page < 1
        || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
        || !['active', 'inactive', 'all'].includes(status)
        || (courtType && !COURT_TYPES.includes(courtType))) {
        return sendJSON(res, 400, { error: 'معايير البحث أو التصفح غير صالحة' });
      }

      const tenantId = currentUser.branch_id == null ? 'central' : `branch:${currentUser.branch_id}`;
      const filters = [tenantId];
      let where = 'tenant_id = $1';
      if (search) {
        filters.push(`%${search}%`);
        where += ` AND (name ILIKE $${filters.length} OR city ILIKE $${filters.length} OR specialization ILIKE $${filters.length})`;
      }
      if (courtType) {
        filters.push(courtType);
        where += ` AND court_type = $${filters.length}`;
      }
      if (status !== 'all') {
        filters.push(status === 'active');
        where += ` AND is_active = $${filters.length}`;
      }

      const countResult = await queryRead(`SELECT COUNT(*)::INTEGER AS count FROM courts WHERE ${where}`, filters);
      const listParams = [...filters, pageSize, (page - 1) * pageSize];
      const courts = await queryRead(
        `SELECT id, name, court_type, specialization, notes, phone, city, address,
                is_active, created_at, updated_at
         FROM courts WHERE ${where}
         ORDER BY name
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams
      );
      return sendJSON(res, 200, {
        items: courts.rows,
        total: countResult.rows[0]?.count || 0,
        page,
        pageSize,
      });
    }

    if (pathname === '/api/courts' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      if (currentUser.role !== 'admin') return sendJSON(res, 403, { error: 'صلاحية المدير مطلوبة' });
      await ensureCourtsSchema();
      let data;
      try {
        data = validateCourtInput(await parseBody(req));
      } catch (error) {
        return sendJSON(res, 400, { error: error.message });
      }
      const tenantId = currentUser.branch_id == null ? 'central' : `branch:${currentUser.branch_id}`;
      try {
        const created = await queryWrite(
          `INSERT INTO courts (id, tenant_id, name, court_type, specialization, notes, phone, city, address, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, name, court_type, specialization, notes, phone, city, address,
                     is_active, created_at, updated_at`,
          [crypto.randomUUID(), tenantId, data.name, data.court_type, data.specialization || null,
            data.notes || null, data.phone || null, data.city || null, data.address || null, currentUser.id]
        );
        return sendJSON(res, 201, created.rows[0]);
      } catch (error) {
        if (error.code === '23505') return sendJSON(res, 409, { error: 'يوجد محكمة نشطة بهذا الاسم بالفعل' });
        throw error;
      }
    }

    const courtPathMatch = pathname.match(/^\/api\/courts\/([^/]+)$/);
    if (courtPathMatch && ['GET', 'PUT', 'DELETE'].includes(method)) {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      if (!isCourtId(courtPathMatch[1])) return sendJSON(res, 400, { error: 'معرّف المحكمة غير صالح' });
      await ensureCourtsSchema();
      const tenantId = currentUser.branch_id == null ? 'central' : `branch:${currentUser.branch_id}`;
      if (method === 'GET') {
        const result = await queryRead(
          `SELECT id, name, court_type, specialization, notes, phone, city, address,
                  is_active, created_at, updated_at
           FROM courts WHERE id = $1 AND tenant_id = $2`,
          [courtPathMatch[1], tenantId]
        );
        return result.rows[0]
          ? sendJSON(res, 200, result.rows[0])
          : sendJSON(res, 404, { error: 'المحكمة غير موجودة' });
      }
      if (currentUser.role !== 'admin') return sendJSON(res, 403, { error: 'صلاحية المدير مطلوبة' });

      if (method === 'DELETE') {
        const result = await queryWrite(
          `UPDATE courts SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND tenant_id = $2
           RETURNING id, name, court_type, specialization, notes, phone, city, address,
                     is_active, created_at, updated_at`,
          [courtPathMatch[1], tenantId]
        );
        return result.rows[0]
          ? sendJSON(res, 200, result.rows[0])
          : sendJSON(res, 404, { error: 'المحكمة غير موجودة' });
      }

      let data;
      try {
        data = validateCourtInput(await parseBody(req), { partial: true });
      } catch (error) {
        return sendJSON(res, 400, { error: error.message });
      }
      const columns = {
        name: 'name',
        court_type: 'court_type',
        specialization: 'specialization',
        notes: 'notes',
        phone: 'phone',
        city: 'city',
        address: 'address',
        is_active: 'is_active',
      };
      const fields = Object.keys(data).filter((field) => columns[field]);
      if (!fields.length) return sendJSON(res, 400, { error: 'لا توجد بيانات لتحديثها' });
      const values = fields.map((field) => data[field]);
      const assignments = fields.map((field, index) => `${columns[field]} = $${index + 3}`);
      assignments.push('updated_at = CURRENT_TIMESTAMP');
      try {
        const result = await queryWrite(
          `UPDATE courts SET ${assignments.join(', ')}
           WHERE id = $1 AND tenant_id = $2
           RETURNING id, name, court_type, specialization, notes, phone, city, address,
                     is_active, created_at, updated_at`,
          [courtPathMatch[1], tenantId, ...values]
        );
        return result.rows[0]
          ? sendJSON(res, 200, result.rows[0])
          : sendJSON(res, 404, { error: 'المحكمة غير موجودة' });
      } catch (error) {
        if (error.code === '23505') return sendJSON(res, 409, { error: 'يوجد محكمة نشطة بهذا الاسم بالفعل' });
        throw error;
      }
    }

    if (pathname === '/api/inventory/branches' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const branchResult = await writePool.query(
        `SELECT id, name, address, phone, is_active, created_at
         FROM branches
         WHERE ($1::INTEGER IS NULL OR id = $1)
         ORDER BY id`,
        [currentUser.branch_id ?? null]
      );
      return sendJSON(res, 200, branchResult.rows);
    }

    if (pathname === '/api/inventory/branches' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      if (currentUser.role !== 'admin') return sendJSON(res, 403, { error: 'صلاحية المدير مطلوبة' });
      await ensurePosSchema();
      const body = await parseBody(req);
      if (!String(body.name || '').trim()) return sendJSON(res, 400, { error: 'اسم الفرع مطلوب' });
      const client = await writePool.connect();
      try {
        await client.query('BEGIN');
        const branch = await client.query(
          `INSERT INTO branches (name, address, phone, is_active)
           VALUES ($1, $2, $3, TRUE) RETURNING *`,
          [String(body.name).trim(), body.address || null, body.phone || null]
        );
        const warehouse = await client.query(
          `INSERT INTO warehouses (branch_id, name, is_default)
           VALUES ($1, 'المخزن الرئيسي', TRUE) RETURNING *`,
          [branch.rows[0].id]
        );
        await client.query('COMMIT');
        return sendJSON(res, 201, { ...branch.rows[0], warehouse: warehouse.rows[0] });
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        if (error.code === '23505') return sendJSON(res, 409, { error: 'اسم الفرع مستخدم بالفعل' });
        throw error;
      } finally {
        client.release();
      }
    }

    if (pathname === '/api/inventory/warehouses' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const rawBranchId = parsedUrl.query.branchId;
      let requestedBranchId = null;
      if (rawBranchId !== undefined && rawBranchId !== null && String(rawBranchId).trim() !== '') {
        requestedBranchId = Number(rawBranchId);
        if (!Number.isSafeInteger(requestedBranchId) || requestedBranchId <= 0) {
          return sendJSON(res, 400, { error: 'معرف الفرع غير صالح' });
        }
        if (currentUser.branch_id != null && requestedBranchId !== Number(currentUser.branch_id)) {
          return sendJSON(res, 403, { error: 'لا يمكنك عرض مخازن فرع آخر' });
        }
      }
      const branchId = requestedBranchId || currentUser.branch_id || null;
      const warehouses = await writePool.query(
        `SELECT w.*, b.name AS branch_name, b.is_active AS branch_active
         FROM warehouses w JOIN branches b ON b.id = w.branch_id
         WHERE ($1::INTEGER IS NULL OR w.branch_id = $1)
           AND ($2::INTEGER IS NULL OR w.branch_id = $2)
         ORDER BY b.id, w.id`,
        [currentUser.branch_id ?? null, branchId]
      );
      return sendJSON(res, 200, warehouses.rows);
    }

    if (pathname === '/api/inventory/warehouses' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      if (currentUser.role !== 'admin') return sendJSON(res, 403, { error: 'صلاحية المدير مطلوبة' });
      await ensurePosSchema();
      const body = await parseBody(req);
      const branchId = Number(body.branchId);
      if (!Number.isSafeInteger(branchId) || branchId <= 0 || !String(body.name || '').trim()) {
        return sendJSON(res, 400, { error: 'الفرع واسم المخزن مطلوبان' });
      }
      if (currentUser.branch_id != null && Number(currentUser.branch_id) !== branchId) {
        return sendJSON(res, 403, { error: 'لا يمكنك إنشاء مخزن في فرع آخر' });
      }
      const created = await writePool.query(
        `INSERT INTO warehouses (branch_id, name, is_default)
         VALUES ($1, $2, NOT EXISTS (SELECT 1 FROM warehouses WHERE branch_id = $1))
         RETURNING *`,
        [branchId, String(body.name).trim()]
      );
      return sendJSON(res, 201, created.rows[0]);
    }

    if (pathname === '/api/inventory/transfers' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      return sendJSON(res, 200, []);
    }

    if (pathname === '/api/categories' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const categories = await writePool.query('SELECT id, name FROM categories ORDER BY name');
      return sendJSON(res, 200, categories.rows);
    }

    if (pathname === '/api/products/add' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      if (currentUser.role !== 'admin') return sendJSON(res, 403, { error: 'صلاحية المدير مطلوبة لإدارة المنتجات' });
      await ensurePosSchema();
      const warehouseCheck = await resolveAuthorizedWarehouseId(currentUser, req.headers['x-branch-warehouse-id']);
      if (!warehouseCheck.ok) return sendJSON(res, warehouseCheck.statusCode, { error: warehouseCheck.error });
      const body = await parseBody(req);
      try {
        const result = await createCentralProduct({
          userId: currentUser.id,
          warehouseId: warehouseCheck.warehouseId,
          productData: body,
          variantData: body,
        });
        centralBroadcaster.broadcast('INVENTORY_MUTATED', { reason: 'product_added' });
        return sendJSON(res, 201, result);
      } catch (error) {
        if (error instanceof PosError) return sendJSON(res, error.statusCode, { error: error.message });
        throw error;
      }
    }

    if (pathname === '/api/products/add-variant' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      if (currentUser.role !== 'admin') return sendJSON(res, 403, { error: 'صلاحية المدير مطلوبة لإدارة المنتجات' });
      await ensurePosSchema();
      const warehouseCheck = await resolveAuthorizedWarehouseId(currentUser, req.headers['x-branch-warehouse-id']);
      if (!warehouseCheck.ok) return sendJSON(res, warehouseCheck.statusCode, { error: warehouseCheck.error });
      const body = await parseBody(req);
      const productId = Number(body.productId);
      if (!Number.isSafeInteger(productId) || productId <= 0) {
        return sendJSON(res, 400, { error: 'معرف المنتج غير صالح' });
      }
      try {
        const result = await createCentralProduct({
          userId: currentUser.id,
          warehouseId: warehouseCheck.warehouseId,
          productData: {},
          variantData: body.variant,
          productId,
        });
        centralBroadcaster.broadcast('INVENTORY_MUTATED', { reason: 'variant_added', productId });
        return sendJSON(res, 201, result);
      } catch (error) {
        if (error instanceof PosError) return sendJSON(res, error.statusCode, { error: error.message });
        throw error;
      }
    }

    if (pathname === '/api/products' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const warehouseCheck = await resolveAuthorizedWarehouseId(
        currentUser,
        req.headers['x-branch-warehouse-id'],
        { fallbackToBranchDefault: true }
      );
      if (!warehouseCheck.ok) return sendJSON(res, warehouseCheck.statusCode, { error: warehouseCheck.error });
      const productResult = await writePool.query(
        `SELECT p.id, p.name, p.description, p.category_id,
           c.name AS category_name, c.name AS "categoryName", p.image_path, p.created_at,
           COALESCE(json_agg(json_build_object(
             'id', pv.id, 'product_id', pv.product_id, 'size', pv.size, 'color', pv.color,
             'sku', pv.sku, 'barcode', pv.barcode, 'purchase_price',
             CASE WHEN $2 = 'admin' THEN pv.purchase_price ELSE 0 END,
             'selling_price', pv.selling_price,
             'stock_quantity', COALESCE(ws.quantity, 0),
             'low_stock_threshold', pv.low_stock_threshold
           )) FILTER (WHERE pv.id IS NOT NULL), '[]'::json) AS variants
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN product_variants pv ON pv.product_id = p.id
         LEFT JOIN warehouse_stock ws ON ws.variant_id = pv.id AND ws.warehouse_id = $1
         WHERE p.is_active = TRUE
         GROUP BY p.id, c.name
         ORDER BY p.created_at DESC`,
        [warehouseCheck.warehouseId, currentUser.role]
      );
      return sendJSON(res, 200, productResult.rows);
    }

    if (pathname === '/api/attendance/me/today' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const attendance = await queryWrite(
        `SELECT id, user_id, attendance_date::TEXT AS attendance_date, check_in, check_out
         FROM attendance_records
         WHERE user_id = $1 AND attendance_date = CURRENT_DATE`,
        [currentUser.id]
      );
      return sendJSON(res, 200, attendance.rows[0] || null);
    }

    if (pathname === '/api/attendance/check-in' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      await parseBody(req);
      const user = await queryWrite(
        'SELECT id, is_active FROM users WHERE id = $1 LIMIT 1',
        [currentUser.id]
      );
      if (!user.rows[0]?.is_active) {
        return sendJSON(res, 403, { error: 'الحساب غير نشط أو غير موجود' });
      }
      const attendance = await queryWrite(
        `INSERT INTO attendance_records (user_id)
         VALUES ($1)
         ON CONFLICT (user_id, attendance_date) DO NOTHING
         RETURNING id`,
        [currentUser.id]
      );
      if (!attendance.rowCount) {
        return sendJSON(res, 409, { error: 'تم تسجيل حضور الموظف لهذا اليوم بالفعل' });
      }
      return sendJSON(res, 200, { success: true });
    }

    if (pathname === '/api/attendance/check-out' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      await parseBody(req);
      const client = await writePool.connect();
      try {
        await client.query('BEGIN');
        const attendance = await client.query(
          `SELECT id FROM attendance_records
           WHERE user_id = $1 AND attendance_date = CURRENT_DATE AND check_out IS NULL
           FOR UPDATE`,
          [currentUser.id]
        );
        if (!attendance.rows[0]) {
          await client.query('ROLLBACK');
          return sendJSON(res, 409, { error: 'يجب تسجيل الحضور قبل الانصراف' });
        }
        const openShift = await client.query(
          "SELECT 1 FROM shifts WHERE user_id = $1 AND status = 'open' LIMIT 1",
          [currentUser.id]
        );
        if (openShift.rowCount) {
          await client.query('ROLLBACK');
          return sendJSON(res, 409, { error: 'أغلق ورديتك أولاً قبل تسجيل الانصراف' });
        }
        await client.query(
          'UPDATE attendance_records SET check_out = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
          [attendance.rows[0].id]
        );
        await client.query('COMMIT');
        return sendJSON(res, 200, { success: true });
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
      } finally {
        client.release();
      }
    }

    if (pathname === '/api/shifts/current' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const warehouseCheck = await resolveAuthorizedWarehouseId(currentUser, req.headers['x-branch-warehouse-id']);
      if (!warehouseCheck.ok) return sendJSON(res, warehouseCheck.statusCode, { error: warehouseCheck.error });
      const shiftResult = await writePool.query(
        `SELECT * FROM shifts WHERE user_id = $1 AND status = 'open'
         AND ($2::INTEGER IS NULL OR warehouse_id = $2)
         ORDER BY id DESC LIMIT 1`,
        [currentUser.id, warehouseCheck.warehouseId]
      );
      return sendJSON(res, 200, shiftResult.rows[0] || null);
    }

    if (pathname === '/api/shifts/open' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const body = await parseBody(req);
      const client = await writePool.connect();
      try {
        await client.query('BEGIN');
        const userResult = await client.query(
          'SELECT id, username, role, branch_id, is_active FROM users WHERE id = $1 FOR SHARE',
          [currentUser.id]
        );
        const user = userResult.rows[0];
        if (!user || !user.is_active) throw new PosError('حساب المستخدم غير نشط أو غير موجود', 401);
        const attendance = await client.query(
          `SELECT id FROM attendance_records
           WHERE user_id = $1 AND attendance_date = CURRENT_DATE
             AND check_in IS NOT NULL AND check_out IS NULL
           FOR UPDATE`,
          [user.id]
        );
        const attendanceRecord = attendance.rows[0];
        if (!attendanceRecord) {
          throw new PosError('سجّل حضورك أولاً قبل فتح الوردية', 403);
        }
        const requestedWarehouseId = Number(req.headers['x-branch-warehouse-id']);
        const warehouseResult = requestedWarehouseId
          ? await client.query('SELECT id, branch_id FROM warehouses WHERE id = $1 AND is_active = TRUE FOR SHARE', [requestedWarehouseId])
          : user.branch_id
            ? await client.query('SELECT id, branch_id FROM warehouses WHERE branch_id = $1 AND is_active = TRUE AND is_default = TRUE ORDER BY id LIMIT 1 FOR SHARE', [user.branch_id])
            : { rows: [] };
        const warehouse = warehouseResult.rows[0];
        if (!warehouse) throw new PosError('لم يتم تحديد مخزن نشط لهذا الجهاز', 409);
        if (user.branch_id != null && Number(warehouse.branch_id) !== Number(user.branch_id)) {
          throw new PosError('المخزن المحدد لا يتبع فرع حسابك', 403);
        }
        const openingCash = Number(body.openingCash || 0);
        if (!Number.isFinite(openingCash) || openingCash < 0) throw new PosError('العهدة الابتدائية غير صحيحة');
        const shiftResult = await client.query(
          `INSERT INTO shifts (user_id, branch_id, warehouse_id, opened_by_name, shift_type, pos_station, opening_cash, opening_notes, attendance_record_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
          [user.id, warehouse.branch_id, warehouse.id, user.username,
            body.shiftType === 'evening' ? 'evening' : 'morning',
            body.posStation || 'الدرج الرئيسي - POS 1', openingCash, body.notes || null,
            attendanceRecord.id]
        );
        await client.query('COMMIT');
        return sendJSON(res, 201, shiftResult.rows[0]);
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        if (error instanceof PosError) return sendJSON(res, error.statusCode, { error: error.message });
        if (error.code === '23505') return sendJSON(res, 409, { error: 'لديك وردية مفتوحة بالفعل على هذا المخزن' });
        throw error;
      } finally {
        client.release();
      }
    }

    if (pathname === '/api/sales/create' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const body = parseWithZod(centralSaleCreateSchema, await parseBody(req));
      const requestedWarehouseId = Number(req.headers['x-branch-warehouse-id']);
      try {
        const result = await createCentralSale({
          userId: currentUser.id,
          warehouseId: Number.isSafeInteger(requestedWarehouseId) && requestedWarehouseId > 0
            ? requestedWarehouseId
            : null,
          saleData: body,
        });
        ensureWebhooksSchema()
          .then(() => centralWebhooks.dispatchEvent({
            queryRead,
            queryWrite,
            enqueueWebhook: centralQueues.enqueueWebhookDelivery,
            event: 'sale.created',
            payload: result,
          }))
          .catch(() => {});
        centralBroadcaster.broadcast('SALE_COMPLETED', {
          saleId: result?.saleId ?? result?.sale?.id ?? result?.id ?? null,
          totalAmount: result?.totalAmount ?? result?.sale?.total_amount ?? null,
        });
        centralBroadcaster.broadcast('INVENTORY_MUTATED', { reason: 'sale' });
        return sendJSON(res, 201, result);
      } catch (error) {
        if (error instanceof PosError) return sendJSON(res, error.statusCode, { error: error.message });
        throw error;
      }
    }

    if (pathname === '/api/sales/kitchen-orders' && method === 'GET') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      try {
        return sendJSON(res, 200, await getCentralKitchenOrders({ userId: currentUser.id }));
      } catch (error) {
        if (error instanceof PosError) return sendJSON(res, error.statusCode, { error: error.message });
        throw error;
      }
    }

    if (pathname === '/api/sales/kitchen-orders/status' && method === 'POST') {
      if (!currentUser?.id) return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      await ensurePosSchema();
      const body = parseWithZod(centralKitchenStatusSchema, await parseBody(req));
      try {
        const updated = await updateCentralKitchenOrderStatus({
          userId: currentUser.id,
          saleId: body.saleId,
          status: body.status,
        });
        centralBroadcaster.broadcast('KITCHEN_ORDER_DISPATCHED', {
          saleId: body.saleId,
          status: body.status,
        });
        return sendJSON(res, 200, updated);
      } catch (error) {
        if (error instanceof PosError) return sendJSON(res, error.statusCode, { error: error.message });
        throw error;
      }
    }

    if (pathname === '/api/auth/refresh' && method === 'POST') {
      if (!currentUser?.id) {
        return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      }
      const activeUser = await queryRead(
        'SELECT id, username, role, branch_id, is_active, password_hash FROM users WHERE id = $1 LIMIT 1',
        [currentUser.id]
      );
      if (!activeUser.rows.length) {
        return sendJSON(res, 401, { error: 'المستخدم غير موجود' });
      }
      if (!activeUser.rows[0].is_active) {
        return sendJSON(res, 403, { error: 'هذا الحساب معطل حالياً' });
      }
      const oldToken = readAuthToken(req);
      if (oldToken) await revokeCentralToken(oldToken);
      const user = activeUser.rows[0];
      const token = signCentralToken(user);
      const userInfo = { id: user.id, username: user.username, role: user.role, branch_id: user.branch_id };
      if (isBrowserSessionRequest(req) || !req.headers.authorization) {
        setSessionCookie(res, token, req);
        return sendJSON(res, 200, {
          cookieAuth: true,
          user: userInfo,
        });
      }
      return sendJSON(res, 200, {
        token,
        user: userInfo,
      });
    }

    if (pathname === '/api/reviews/sync' && method === 'POST') {
      if (!currentUser?.id) {
        return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      }

      const activeUser = await queryRead(
        'SELECT id, branch_id, is_active FROM users WHERE id = $1 LIMIT 1',
        [currentUser.id]
      );
      if (!activeUser.rows.length) {
        return sendJSON(res, 401, { error: 'المستخدم غير موجود' });
      }
      if (!activeUser.rows[0].is_active) {
        return sendJSON(res, 403, { error: 'هذا الحساب معطل حالياً' });
      }

      let review;
      try {
        review = reviewSchema.validate((await parseBody(req, 6_000_000)).review);
      } catch (error) {
        return sendJSON(res, error.statusCode || 400, { error: error.message });
      }

      const positiveTags = new Set([
        'أسرع في البيع', 'سهولة الاستخدام', 'تقارير مفيدة', 'دعم جيد', 'ثبات النظام', 'إدارة المخزون',
      ]);
      const negativeTags = new Set([
        'النظام بطيء', 'ميزة ناقصة', 'صعب التعلم', 'الدعم بطيء', 'أخطاء تقنية', 'إدارة المخزون',
      ]);
      const allowedTags = review.rating >= 4 ? positiveTags : negativeTags;
      const tags = [...new Set(review.tags || [])];
      if (tags.some((tag) => !allowedTags.has(tag))) {
        return sendJSON(res, 400, { error: 'أحد الوسوم المختارة غير مناسب لهذا التقييم' });
      }
      if (review.rating < 4 && review.consent) {
        return sendJSON(res, 400, { error: 'موافقة النشر متاحة للتقييمات الإيجابية فقط' });
      }

      const consent = review.rating >= 4 && review.consent === true;
      const businessName = consent ? String(review.businessName || '').trim().slice(0, 160) || null : null;
      const businessLogo = consent
        ? typeof review.businessLogo === 'string' && review.businessLogo.length <= 5_000_000
          ? review.businessLogo || null
          : null
        : null;
      if (consent && review.businessLogo && !businessLogo) {
        return sendJSON(res, 400, { error: 'حجم شعار النشاط كبير جدًا لإرساله' });
      }
      const tenantId = activeUser.rows[0].branch_id == null
        ? 'central'
        : `branch:${activeUser.rows[0].branch_id}`;
      if (review.userId == null
        || String(review.userId) !== String(activeUser.rows[0].id)
        || review.tenantId !== tenantId) {
        return sendJSON(res, 403, { error: 'لا يمكن مزامنة تقييم تابع لحساب أو فرع آخر' });
      }

      await ensureReviewsSchema();
      await queryWrite(`
        INSERT INTO reviews (
          tenant_id, user_id, rating, tags, comment, status, sector, app_version,
          consent, business_name, business_logo
        )
        VALUES ($1, $2, $3, $4::jsonb, $5, 'pending', $6, $7, $8, $9, $10)
        ON CONFLICT (tenant_id, user_id) DO UPDATE SET
          rating = EXCLUDED.rating,
          tags = EXCLUDED.tags,
          comment = EXCLUDED.comment,
          status = 'pending',
          sector = EXCLUDED.sector,
          app_version = EXCLUDED.app_version,
          consent = EXCLUDED.consent,
          business_name = EXCLUDED.business_name,
          business_logo = EXCLUDED.business_logo,
          updated_at = CURRENT_TIMESTAMP
      `, [
        tenantId,
        activeUser.rows[0].id,
        review.rating,
        JSON.stringify(tags),
        review.comment || null,
        typeof review.sector === 'string' ? review.sector.slice(0, 80) : null,
        typeof review.appVersion === 'string' ? review.appVersion.slice(0, 40) : null,
        consent,
        businessName,
        businessLogo,
      ]);
      return sendJSON(res, 200, { success: true, tenantId });
    }

    if (pathname === '/api/auth/profile' && ['GET', 'PUT'].includes(method)) {
      if (!currentUser?.id) {
        return sendJSON(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      }

      await ensureProfileSchema();
      const activeUser = await queryRead(
        'SELECT id, username, role, is_active FROM users WHERE id = $1 LIMIT 1',
        [currentUser.id]
      );
      if (!activeUser.rows.length) {
        return sendJSON(res, 401, { error: 'المستخدم غير موجود' });
      }
      if (!activeUser.rows[0].is_active) {
        return sendJSON(res, 403, { error: 'هذا الحساب معطل حالياً' });
      }

      if (method === 'GET') {
        const result = await queryRead(
          `SELECT id, username, role, full_name AS "fullName",
             first_name AS "firstName", last_name AS "lastName", phone, email,
             gender, date_of_birth::TEXT AS "dateOfBirth", country, city, address,
             created_at AS "createdAt"
           FROM users WHERE id = $1 LIMIT 1`,
          [currentUser.id]
        );
        return sendJSON(res, 200, { profile: result.rows[0] });
      }

      let profile;
      try {
        profile = personalProfileSchema.validate(await parseBody(req));
      } catch (error) {
        return sendJSON(res, 400, { error: error.message });
      }

      const columns = {
        firstName: 'first_name',
        lastName: 'last_name',
        email: 'email',
        phone: 'phone',
        gender: 'gender',
        dateOfBirth: 'date_of_birth',
        country: 'country',
        city: 'city',
        address: 'address',
      };
      const updates = Object.entries(columns)
        .filter(([field]) => profile[field] !== undefined)
        .map(([field, column]) => [column, profile[field]]);
      if (profile.firstName !== undefined || profile.lastName !== undefined) {
        const existingProfile = await queryRead(
          'SELECT first_name, last_name, full_name FROM users WHERE id = $1 LIMIT 1',
          [currentUser.id]
        );
        const current = existingProfile.rows[0];
        const legacyName = String(current.full_name || '').trim();
        const legacyFirstName = legacyName.split(/\s+/)[0] || null;
        const legacyLastName = current.first_name && legacyName.startsWith(current.first_name)
          ? legacyName.slice(current.first_name.length).trim() || null
          : legacyName.split(/\s+/).slice(1).join(' ') || null;
        const firstName = profile.firstName === undefined
          ? current.first_name ?? legacyFirstName
          : profile.firstName;
        const lastName = profile.lastName === undefined
          ? current.last_name ?? legacyLastName
          : profile.lastName;
        updates.push(['full_name', [firstName, lastName].filter(Boolean).join(' ') || null]);
      }

      const values = updates.map(([, value]) => value);
      const assignments = updates.map(([column], index) => `${column} = $${index + 1}`).join(', ');
      values.push(currentUser.id);
      const result = await queryWrite(
        `UPDATE users SET ${assignments} WHERE id = $${values.length}
         RETURNING id, username, role, full_name AS "fullName",
           first_name AS "firstName", last_name AS "lastName", phone, email,
           gender, date_of_birth::TEXT AS "dateOfBirth", country, city, address,
           created_at AS "createdAt"`,
        values
      );
      return sendJSON(res, 200, { profile: result.rows[0] });
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      if (!currentUser) return sendJSON(res, 401, { error: 'غير مصرح به (Token غير صالح)' });
      return sendJSON(res, 200, { user: currentUser });
    }

    // Protected Admin Routes Guard with Live Database Verification
    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      if (!currentUser || !currentUser.id) {
        return sendJSON(res, 401, { error: 'غير مصرح: يجب تسجيل الدخول برمز صالح' });
      }

      // Verify user from Database (Live check to prevent forged/stale token privilege escalation)
      const userCheck = await queryRead(
        'SELECT id, username, role, is_active FROM users WHERE id = $1 LIMIT 1',
        [currentUser.id]
      );

      if (!userCheck.rows || userCheck.rows.length === 0) {
        return sendJSON(res, 401, { error: 'المستخدم صاحب هذا الرمز غير موجود بقاعدة البيانات' });
      }

      const activeUser = userCheck.rows[0];
      if (!activeUser.is_active) {
        return sendJSON(res, 403, { error: 'هذا الحساب معطل حالياً، غير مصرح بالوصول' });
      }

      if (activeUser.role !== 'admin') {
        return sendJSON(res, 403, { error: 'مرفوض: هذه العملية تتطلب صلاحية مدير النظام' });
      }
    }

    // -------------------------------------------------------------
    // 3. Admin - Infrastructure Health
    // -------------------------------------------------------------
    if (pathname === '/api/admin/health' && method === 'GET') {
      const dbHealth = await checkHealth();
      return sendJSON(res, 200, {
        server: {
          instanceId: INSTANCE_ID,
          port: PORT,
          uptimeSeconds: Math.floor((Date.now() - serverStartTime) / 1000),
          nodeVersion: process.version,
          platform: process.platform,
          requestsCount: totalRequestsHandled,
        },
        database: {
          primary: dbHealth.primary,
          replica: dbHealth.replica,
        },
        queues: await centralQueues.getHealth(),
        replicationMode: process.env.PG_REPLICA_HOST !== process.env.PGHOST ? 'Dedicated Replica' : 'Single Host Dual-Pool',
      });
    }

    // -------------------------------------------------------------
    // 4. Admin - Enterprise Profiles (6 Sectors)
    // -------------------------------------------------------------
    if (pathname === '/api/admin/profiles' && method === 'GET') {
      return sendJSON(res, 200, ENTERPRISE_PROFILES);
    }

    // -------------------------------------------------------------
    // 5. Admin - Branches Management (Read from Replica, Write to Master)
    // -------------------------------------------------------------
    if (pathname === '/api/admin/branches' && method === 'GET') {
      const branches = await queryRead('SELECT * FROM branches ORDER BY id ASC');
      return sendJSON(res, 200, branches.rows);
    }

    if (pathname === '/api/admin/branches' && method === 'POST') {
      const { name, address, phone, is_active } = parseWithZod(centralBranchCreateSchema, await parseBody(req));

      try {
        const insertRes = await queryWrite(
          `INSERT INTO branches (name, address, phone, is_active)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [name, address ? String(address).trim() : '', phone ? String(phone).trim() : '', is_active !== false]
        );
        return sendJSON(res, 201, insertRes.rows[0]);
      } catch (err) {
        if (err.code === '23505') {
          return sendJSON(res, 409, { error: 'اسم الفرع مستخدم بالفعل' });
        }
        throw err;
      }
    }

    // -------------------------------------------------------------
    // 6. Admin - Users Management
    // -------------------------------------------------------------
    if (pathname === '/api/admin/users' && method === 'GET') {
      const users = await queryRead(
        `SELECT u.id, u.username, u.role, u.branch_id, u.is_active, u.created_at, b.name as branch_name
         FROM users u
         LEFT JOIN branches b ON u.branch_id = b.id
         ORDER BY u.id ASC`
      );
      return sendJSON(res, 200, users.rows);
    }

    if (pathname === '/api/admin/users' && method === 'POST') {
      const { username: cleanUsername, password, role: cleanRole, branch_id } = parseWithZod(
        centralUserCreateSchema,
        await parseBody(req)
      );

      try {
        const hash = hashPassword(password);
        const insertUser = await queryWrite(
          `INSERT INTO users (username, password_hash, role, branch_id, is_active)
           VALUES ($1, $2, $3, $4, TRUE)
           RETURNING id, username, role, branch_id, is_active, created_at`,
          [cleanUsername, hash, cleanRole, branch_id || null]
        );
        return sendJSON(res, 201, insertUser.rows[0]);
      } catch (err) {
        if (err.code === '23505') {
          return sendJSON(res, 409, { error: 'اسم المستخدم مسجل مسبقاً' });
        }
        throw err;
      }
    }

    // -------------------------------------------------------------
    // 7. Admin - System Settings
    // -------------------------------------------------------------
    if (pathname === '/api/admin/settings' && method === 'GET') {
      const settings = await queryRead('SELECT * FROM system_settings');
      const settingsMap = {};
      for (const row of settings.rows) {
        settingsMap[row.key] = row.value;
      }
      return sendJSON(res, 200, settingsMap);
    }

    if (pathname === '/api/admin/settings' && method === 'POST') {
      const body = parseWithZod(centralSettingsBodySchema, await parseBody(req));
      for (const [key, val] of Object.entries(body)) {
        await queryWrite(
          `INSERT INTO system_settings (key, value, updated_at)
           VALUES ($1, $2, CURRENT_TIMESTAMP)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
          [key, String(val)]
        );
      }
      return sendJSON(res, 200, { success: true, message: 'تم حفظ الإعدادات بنجاح' });
    }

    // -------------------------------------------------------------
    // 8. Admin - Cloud sync device keys (the key is shown once, only its hash is kept)
    // -------------------------------------------------------------
    if (pathname === '/api/admin/sync-devices' && method === 'GET') {
      await ensureSyncSchema();
      const devices = await queryRead(
        `SELECT id, branch_id, name, created_at, last_seen_at, revoked_at, expires_at
         FROM sync_devices ORDER BY id ASC`
      );
      return sendJSON(res, 200, devices.rows);
    }

    if (pathname === '/api/admin/sync-devices' && method === 'POST') {
      await ensureSyncSchema();
      const { branch_id: branchId, name } = parseWithZod(centralSyncDeviceCreateSchema, await parseBody(req));
      const branch = await queryRead('SELECT id FROM branches WHERE id = $1', [branchId]);
      if (!branch.rows.length) return sendJSON(res, 404, { error: 'الفرع غير موجود' });
      const key = syncIngest.newDeviceKey();
      const inserted = await queryWrite(
        `INSERT INTO sync_devices (branch_id, name, key_hash, created_by)
         VALUES ($1, $2, $3, $4) RETURNING id, branch_id, name, created_at`,
        [branchId, name, syncIngest.hashKey(key), currentUser.id]
      );
      return sendJSON(res, 201, { ...inserted.rows[0], key });
    }

    // A synced picture by hash, for the admin/mobile app. A branch-bound user only sees their own branch's files.
    const fileMatch = /^\/api\/admin\/sync-files\/([0-9a-f]{64})$/.exec(pathname);
    if (fileMatch && method === 'GET') {
      await ensureSyncSchema();
      const file = await syncIngest.readFile(queryRead, fileMatch[1], currentUser.branch_id ?? null);
      if (!file) return sendJSON(res, 404, { error: 'الملف غير موجود' });
      res.writeHead(200, {
        'Content-Type': file.mime,
        'Content-Length': file.data.length,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(file.data);
    }

    // Set (or clear with null) the date a device's cloud subscription ends.
    if (pathname === '/api/admin/sync-devices/subscription' && method === 'POST') {
      await ensureSyncSchema();
      const { id, expires_at: expiresAt } = parseWithZod(centralSyncDeviceSubscriptionSchema, await parseBody(req));
      const updated = await queryWrite(
        'UPDATE sync_devices SET expires_at = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id, expires_at',
        [id, expiresAt]
      );
      if (!updated.rows.length) return sendJSON(res, 404, { error: 'الجهاز غير موجود أو ملغى' });
      return sendJSON(res, 200, updated.rows[0]);
    }

    if (pathname === '/api/admin/sync-devices/revoke' && method === 'POST') {
      await ensureSyncSchema();
      const { id } = parseWithZod(centralIdBodySchema, await parseBody(req));
      const revoked = await queryWrite(
        `UPDATE sync_devices SET revoked_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
        [id]
      );
      if (!revoked.rows.length) return sendJSON(res, 404, { error: 'الجهاز غير موجود أو ملغى بالفعل' });
      return sendJSON(res, 200, { success: true });
    }

    // -------------------------------------------------------------
    // 8b. Admin - Central Outgoing Webhooks (BullMQ backed)
    // -------------------------------------------------------------
    if (pathname === '/api/admin/webhooks' && method === 'GET') {
      await ensureWebhooksSchema();
      return sendJSON(res, 200, {
        events: centralWebhooks.CENTRAL_WEBHOOK_EVENTS,
        webhooks: await centralWebhooks.list(queryRead),
      });
    }

    if (pathname === '/api/admin/webhooks' && method === 'POST') {
      await ensureWebhooksSchema();
      const body = parseWithZod(centralWebhookCreateSchema, await parseBody(req));
      try {
        const created = await centralWebhooks.create(queryWrite, body);
        return sendJSON(res, 201, created);
      } catch (error) {
        return sendJSON(res, error.statusCode || 400, { error: error.message });
      }
    }

    if (pathname === '/api/admin/webhooks/update' && method === 'POST') {
      await ensureWebhooksSchema();
      const body = parseWithZod(centralWebhookUpdateSchema, await parseBody(req));
      try {
        const updated = await centralWebhooks.update(queryWrite, queryRead, body.id, body);
        return sendJSON(res, 200, updated);
      } catch (error) {
        return sendJSON(res, error.statusCode || 400, { error: error.message });
      }
    }

    if (pathname === '/api/admin/webhooks/delete' && method === 'POST') {
      await ensureWebhooksSchema();
      const { id } = parseWithZod(centralIdBodySchema, await parseBody(req));
      const deleted = await centralWebhooks.remove(queryWrite, id);
      if (!deleted) return sendJSON(res, 404, { error: 'الويب هوك غير موجود' });
      return sendJSON(res, 200, { success: true });
    }

    if (pathname === '/api/admin/webhooks/test' && method === 'POST') {
      await ensureWebhooksSchema();
      const { id } = parseWithZod(centralIdBodySchema, await parseBody(req));
      try {
        const result = await centralWebhooks.testWebhook({ queryRead, queryWrite, id });
        return sendJSON(res, 200, result);
      } catch (error) {
        return sendJSON(res, error.statusCode || 400, { error: error.message });
      }
    }

    // -------------------------------------------------------------
    // 9. Admin - Mobile app reports (read-only, from synced shop data)
    // -------------------------------------------------------------
    if (pathname.startsWith('/api/admin/mobile/') && method === 'GET') {
      await ensureSyncSchema();
      try {
        if (pathname === '/api/admin/mobile/summary') {
          return sendJSON(res, 200, await mobileReports.getSummary(queryRead, mobileReports.parseRange(parsedUrl.query)));
        }
        if (pathname === '/api/admin/mobile/sales') {
          return sendJSON(res, 200, await mobileReports.listSales(queryRead, parsedUrl.query));
        }
        if (pathname === '/api/admin/mobile/low-stock') {
          return sendJSON(res, 200, await mobileReports.listLowStock(queryRead, parsedUrl.query));
        }
        if (pathname === '/api/admin/mobile/open-shifts') {
          return sendJSON(res, 200, await mobileReports.listOpenShifts(queryRead, parsedUrl.query));
        }
      } catch (error) {
        if (error.statusCode === 400) return sendJSON(res, 400, { error: error.message });
        throw error;
      }
    }

    // 404 Route Not Found
    return sendJSON(res, 404, { error: `المسار غير موجود: [${method}] ${pathname}` });

  } catch (err) {
    if (err.statusCode === 400 || err.statusCode === 413 || err.statusCode === 415) {
      return sendJSON(res, err.statusCode, {
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.issues ? { details: err.issues } : {}),
      });
    }
    console.error('Server Internal Error:', err);
    return sendJSON(res, 500, { error: 'حدث خطأ غير متوقع في الخادم' });
  }
}

function createCentralHttpServer(env = process.env) {
  const sslCertPath = String(env.CENTRAL_SSL_CERT || '').trim();
  const sslKeyPath = String(env.CENTRAL_SSL_KEY || '').trim();
  const bindHost = String(env.CENTRAL_BIND_HOST || BIND_HOST).trim();
  if (Boolean(sslCertPath) !== Boolean(sslKeyPath)) {
    throw new Error('يجب تحديد كل من CENTRAL_SSL_CERT و CENTRAL_SSL_KEY معًا لتفعيل HTTPS المباشر');
  }
  if (env.NODE_ENV === 'production' && !isLoopbackHost(bindHost) && !sslCertPath) {
    throw new Error('لا يُسمح بتشغيل الخادم المركزي بدون HTTPS على واجهة شبكة عامة في الإنتاج');
  }
  if (sslCertPath && sslKeyPath) {
    return {
      protocol: 'https',
      server: https.createServer({
        cert: fs.readFileSync(path.resolve(__dirname, sslCertPath)),
        key: fs.readFileSync(path.resolve(__dirname, sslKeyPath)),
        minVersion: 'TLSv1.2',
      }, handleRequest),
    };
  }
  return {
    protocol: 'http',
    server: http.createServer(handleRequest),
  };
}

let server = null;

async function startCentralServer() {
  try {
    validateCentralEnv(process.env);
    const created = createCentralHttpServer(process.env);
    server = created.server;

    const health = await ensureDatabaseReady();
    console.log('✅ [PostgreSQL Central]: master connection verified', health.primary);
    if (health.replica.status === 'OK') {
      console.log('✅ [PostgreSQL Central]: replica connection verified', health.replica);
    } else {
      console.warn('⚠️ [PostgreSQL Central]: replica unavailable, app will continue with primary fallback.', health.replica.error);
    }

    await centralQueues.init();

    // Keep idle upstream sockets alive slightly longer than Nginx's keepalive_timeout (65s)
    server.keepAliveTimeout = 66_000;
    server.headersTimeout = 67_000;

    centralBroadcaster.attach(server, '/ws', {
      authenticate: (req) => authenticate(req),
    });

    server.listen(PORT, BIND_HOST, () => {
      console.log(`🚀 [FOX.CLOUD Central Server]: Running on ${created.protocol}://${BIND_HOST}:${PORT}`);
      console.log(`📡 [Master Database]: Connected (Write Pool)`);
      console.log(`📖 [Replica Database]: ${health.replica.status === 'OK' ? 'Connected (Read Replica)' : 'Unavailable - fallback to primary enabled'}`);
    });
  } catch (error) {
    console.error('❌ [PostgreSQL Central Startup Failed]:', error.message);
    console.error('💡 [Fix]: set PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE and ensure PostgreSQL is running before launching the central server.');
    process.exit(1);
  }
}

async function shutdownCentralServer() {
  centralBroadcaster.close();
  await centralQueues.close();
  if (!server) {
    await closePools();
    process.exit(0);
    return;
  }
  server.closeIdleConnections?.();
  server.close(async () => {
    await closePools();
    process.exit(0);
  });
}

if (require.main === module) {
  process.on('SIGINT', shutdownCentralServer);
  process.on('SIGTERM', shutdownCentralServer);
  startCentralServer();
}

module.exports = {
  isLoopbackHost,
  isHttpsRequest,
  createCentralHttpServer,
  handleRequest,
  authenticate,
  parseCookies,
};
