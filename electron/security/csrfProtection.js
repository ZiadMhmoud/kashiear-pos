/**
 * Kashiear POS - Robust Anti-CSRF (Cross-Site Request Forgery) Protection Module
 * Provides cryptographic HMAC tokens, Origin/Referer verification, and Express middleware.
 */

const crypto = require('node:crypto');
const { getAllowedOrigins, normalizeOrigin } = require('./corsPolicy');
const { setSecureCookie } = require('./cookiePolicy');

// Secret initialization: Uses CSRF_SECRET or JWT_SECRET if available, or a strong ephemeral secret
let csrfSecret = process.env.CSRF_SECRET || process.env.JWT_SECRET;
if (!csrfSecret || csrfSecret.length < 32) {
  csrfSecret = crypto.randomBytes(64).toString('hex');
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);
const TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Generate a cryptographically signed Anti-CSRF token.
 *
 * @param {string|number} [sessionBinding=''] Optional identifier (e.g. userId or sessionId)
 * @returns {string} Signed CSRF token
 */
function generateCsrfToken(sessionBinding = '') {
  const salt = crypto.randomBytes(16).toString('hex');
  const timestamp = Date.now();
  const bindingStr = sessionBinding !== undefined && sessionBinding !== null ? String(sessionBinding) : '';
  const bindingEncoded = bindingStr ? Buffer.from(bindingStr, 'utf8').toString('base64url') : '';
  const payload = `${salt}.${timestamp}.${bindingEncoded}`;
  const hmac = crypto.createHmac('sha256', csrfSecret).update(payload).digest('hex');
  return `${payload}.${hmac}`;
}

/**
 * Verify a cryptographically signed Anti-CSRF token.
 *
 * @param {string} token The token to verify
 * @param {string|number} [expectedBinding=null] Expected session/user binding if any
 * @param {Object} [options]
 * @param {number} [options.maxAgeMs=86400000] Maximum token lifetime
 * @returns {{ valid: boolean, reason?: string }}
 */
function verifyCsrfToken(token, expectedBinding = null, { maxAgeMs = TOKEN_MAX_AGE_MS } = {}) {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'missing_or_invalid_format' };
  }

  const parts = token.split('.');
  if (parts.length !== 4) {
    return { valid: false, reason: 'malformed_token' };
  }

  const [salt, timestampStr, bindingEncoded, hmacReceived] = parts;
  const timestamp = Number(timestampStr);

  if (!salt || Number.isNaN(timestamp) || !hmacReceived) {
    return { valid: false, reason: 'invalid_components' };
  }

  const now = Date.now();
  // Check expiration
  if (now - timestamp > maxAgeMs) {
    return { valid: false, reason: 'token_expired' };
  }
  // Allow at most 5 minutes clock skew into the future
  if (timestamp - now > 5 * 60 * 1000) {
    return { valid: false, reason: 'future_timestamp' };
  }

  // Check user/session binding if provided
  if (expectedBinding !== null && expectedBinding !== undefined) {
    const decodedBinding = bindingEncoded ? Buffer.from(bindingEncoded, 'base64url').toString('utf8') : '';
    if (decodedBinding !== String(expectedBinding)) {
      return { valid: false, reason: 'binding_mismatch' };
    }
  }

  // Verify HMAC signature using constant-time comparison
  const payload = `${salt}.${timestamp}.${bindingEncoded}`;
  const expectedHmac = crypto.createHmac('sha256', csrfSecret).update(payload).digest('hex');

  const bufReceived = Buffer.from(hmacReceived, 'hex');
  const bufExpected = Buffer.from(expectedHmac, 'hex');

  if (bufReceived.length !== bufExpected.length || !crypto.timingSafeEqual(bufReceived, bufExpected)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  return { valid: true };
}

/**
 * Check if a given origin is trusted.
 *
 * @param {string} origin
 * @param {Object} [req]
 * @returns {boolean}
 */
function isOriginTrusted(origin, req = null) {
  if (!origin) return false;
  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin || normalizedOrigin === '*' || normalizedOrigin === 'null') return false;

  const allowed = getAllowedOrigins();
  if (allowed.has(normalizedOrigin)) return true;

  // Check same-origin against Host header
  if (req?.headers?.host) {
    const host = String(req.headers.host).trim().toLowerCase();
    if (normalizedOrigin === `http://${host}` || normalizedOrigin === `https://${host}`) {
      return true;
    }
  }

  return false;
}

/**
 * Validate request origin and referer.
 *
 * @param {Object} req Incoming HTTP request
 * @returns {boolean|null} true = trusted, false = untrusted, null = no origin headers present
 */
function validateRequestOrigin(req) {
  const secFetchSite = String(req.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
  const origin = req.headers?.origin;
  if (origin) {
    if (normalizeOrigin(origin) === 'null') {
      return false;
    }
    return isOriginTrusted(origin, req);
  }

  const referer = req.headers?.referer;
  if (referer) {
    try {
      const parsed = new URL(referer);
      return isOriginTrusted(parsed.origin, req);
    } catch {
      return false;
    }
  }

  if (secFetchSite === 'cross-site') {
    return false;
  }

  return null;
}

/**
 * Extract CSRF token from request headers, body, or query.
 */
function extractTokenFromRequest(req) {
  return (
    req.headers?.['x-csrf-token'] ||
    req.headers?.['csrf-token'] ||
    req.headers?.['x-xsrf-token'] ||
    req.body?._csrf ||
    req.query?._csrf ||
    null
  );
}

/**
 * Verify incoming request against CSRF attacks.
 *
 * @param {Object} req Incoming HTTP request
 * @param {Object} [options]
 * @returns {{ valid: boolean, code?: string, message?: string, reason?: string }}
 */
function verifyCsrfRequest(req, options = {}) {
  const method = (req.method || 'GET').toUpperCase();

  // Safe HTTP methods do not mutate server state
  if (SAFE_METHODS.has(method)) {
    return { valid: true };
  }

  // 1. Origin / Referer validation
  const originStatus = validateRequestOrigin(req);
  if (originStatus === false) {
    return {
      valid: false,
      code: 'CSRF_ORIGIN_INVALID',
      message: 'تم رفض الطلب: مصدر الطلب غير موثوق به (CSRF Origin Mismatch)',
    };
  }

  // 2. Token validation
  const token = extractTokenFromRequest(req);
  if (token) {
    const verification = verifyCsrfToken(token, options.expectedBinding);
    if (!verification.valid) {
      return {
        valid: false,
        code: 'CSRF_TOKEN_INVALID',
        message: 'تم رفض الطلب: رمز حماية CSRF غير صالح أو منتهي الصلاحية',
        reason: verification.reason,
      };
    }
    return { valid: true, tokenValidated: true };
  }

  // 3. Custom Header validation:
  // Standard HTML forms (<form>) and cross-origin image/script tags cannot send
  // custom headers such as 'Authorization: Bearer ...' or 'X-Requested-With'.
  // Any attempt to set custom headers in a browser triggers a CORS preflight.
  const hasBearerAuth = /^Bearer\s+\S+/.test(String(req.headers?.authorization || ''));
  const hasCustomHeader = Boolean(req.headers?.['x-requested-with']);

  if (!options.strict && (hasBearerAuth || hasCustomHeader)) {
    return { valid: true, headerValidated: true };
  }

  return {
    valid: false,
    code: 'CSRF_TOKEN_REQUIRED',
    message: 'تم رفض الطلب: رمز حماية CSRF مطلوب للعمليات التي تُغير البيانات',
  };
}

/**
 * Express Middleware for Anti-CSRF Protection.
 */
function csrfProtection(options = {}) {
  const exemptPaths = options.exemptPaths || [
    '/api/system/health',
    '/system/health',
    '/api/auth/csrf-token',
    '/api/csrf-token',
    '/auth/csrf-token',
    '/csrf-token',
  ];

  return function csrfMiddleware(req, res, next) {
    req.csrfToken = (binding) => generateCsrfToken(binding);

    const path = req.path || req.url || '';
    if (exemptPaths.some((p) => (typeof p === 'string' ? path === p || path.startsWith(p) : p.test(path)))) {
      return next();
    }

    const result = verifyCsrfRequest(req, options);
    if (!result.valid) {
      return res.status(403).json({
        error: result.message,
        code: result.code,
        reason: result.reason,
      });
    }

    next();
  };
}

/**
 * Handler to issue an Anti-CSRF token and set secure cookie / header.
 */
function csrfTokenHandler(req, res) {
  const binding = req.user?.id || req.user?.username || '';
  const token = generateCsrfToken(binding);

  res.setHeader('X-CSRF-Token', token);
  setSecureCookie(res, req, 'XSRF-TOKEN', token, {
    httpOnly: false,
    sameSite: 'Strict',
    maxAge: Math.floor(TOKEN_MAX_AGE_MS / 1000),
  });

  if (typeof res.json === 'function') {
    return res.json({ csrfToken: token });
  }

  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  return res.end(JSON.stringify({ csrfToken: token }));
}

module.exports = {
  generateCsrfToken,
  verifyCsrfToken,
  isOriginTrusted,
  validateRequestOrigin,
  extractTokenFromRequest,
  verifyCsrfRequest,
  csrfProtection,
  csrfTokenHandler,
  SAFE_METHODS,
  TOKEN_MAX_AGE_MS,
};
