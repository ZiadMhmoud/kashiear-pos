const { applySecurityHeaders, isProduction } = require('./securityHeaders');
const { isHttpsRequest } = require('./cookiePolicy');

// Electron renderer communicates via IPC (preload.js), so HTTP 'null' origin is never trusted;
// Vite dev servers are allowed only outside production.
const DEFAULT_ALLOWED_ORIGINS = [];
const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://localhost:5173',
  'https://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'https://localhost:5174',
  'https://127.0.0.1:5174',
];

const DEFAULT_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const DEFAULT_HEADERS = 'Content-Type, Authorization, X-Requested-With, X-Branch-Warehouse-Id, X-CSRF-Token, CSRF-Token, X-XSRF-Token';

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '').toLowerCase();
}

function getAllowedOrigins() {
  const configuredOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map(normalizeOrigin)
    .filter((origin) => Boolean(origin) && origin !== '*' && origin !== 'null');

  return new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(isProduction() ? [] : DEV_ORIGINS),
    ...configuredOrigins,
  ]);
}

function applyCorsPolicy(req, res, { methods = DEFAULT_METHODS, headers = DEFAULT_HEADERS } = {}) {
  const isHttps = isHttpsRequest(req);
  applySecurityHeaders(res, { isHttps, req });
  const origin = req.headers.origin;
  const normalizedOrigin = origin ? normalizeOrigin(origin) : '';
  const vary = res.getHeader('Vary');
  const varyValues = String(vary || '')
    .split(',')
    .map((value) => value.trim().toLowerCase());

  if (!varyValues.includes('origin')) {
    res.setHeader('Vary', vary ? `${vary}, Origin` : 'Origin');
  }

  // Always reject 'null' origin (sandboxed iframes, data: URIs, etc.) to prevent CORS/CSRF-like attacks.
  if (normalizedOrigin === 'null') {
    return false;
  }

  const host = String(req?.headers?.host || '').trim().toLowerCase();
  const isSameOrigin = Boolean(host && normalizedOrigin)
    && normalizedOrigin === `${isHttps ? 'https' : 'http'}://${host}`;
  const isAllowedCrossOrigin = Boolean(origin) && getAllowedOrigins().has(normalizedOrigin);

  if (origin && !isSameOrigin && !isAllowedCrossOrigin) {
    return false;
  }

  if (origin && isAllowedCrossOrigin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', headers);
    res.writeHead(204);
    res.end();
    return true;
  }

  return true;
}

module.exports = {
  applyCorsPolicy,
  getAllowedOrigins,
  normalizeOrigin,
  DEFAULT_ALLOWED_ORIGINS,
  DEV_ORIGINS,
};
