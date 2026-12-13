/**
 * Centralized HTTP Cookie Security Policy (SameSite, Secure, HttpOnly, Injection & Prototype Guards).
 * Used across Central Server, Express API Server, and CSRF protection handlers.
 */

const { isProduction } = require('./securityHeaders');

const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const FORBIDDEN_COOKIE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);
const MAX_COOKIE_HEADER_BYTES = 16 * 1024;
const MAX_COOKIE_PAIRS = 50;

function isLoopbackHost(host) {
  return LOOPBACK_ADDRS.has(String(host || '').trim().toLowerCase());
}

/**
 * Determine whether the incoming HTTP request arrived over HTTPS
 * (either direct TLS or via a trusted loopback reverse proxy).
 */
function isHttpsRequest(req) {
  if (!req) return false;
  if (req.secure === true || req.socket?.encrypted === true) return true;
  const peer = String(req.socket?.remoteAddress || '');
  if (!isLoopbackHost(peer)) return false;
  const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return forwardedProto === 'https';
}

function resolveSecureFlag(req, explicitSecure) {
  if (isProduction()) return true;
  if (typeof explicitSecure === 'boolean') return explicitSecure || isHttpsRequest(req);
  return isHttpsRequest(req);
}

function normalizeSameSite(value = 'Strict') {
  const normalized = String(value || 'Strict').trim().toLowerCase();
  if (normalized === 'strict') return 'Strict';
  if (normalized === 'lax') return 'Lax';
  if (normalized === 'none') return 'None';
  throw new Error(`Invalid SameSite cookie attribute: ${value}`);
}

function assertSafeAttributeValue(label, val) {
  const str = String(val);
  if (CONTROL_CHARS_RE.test(str) || str.includes(';')) {
    throw new Error(`Invalid characters in cookie ${label}`);
  }
  return str;
}

/**
 * Serialize a cookie with strict security defaults:
 * Path=/, HttpOnly, SameSite=Strict, and Secure (when HTTPS or production).
 */
function serializeCookie(name, value, options = {}) {
  const cookieName = String(name || '').trim();
  if (!COOKIE_NAME_RE.test(cookieName) || FORBIDDEN_COOKIE_KEYS.has(cookieName)) {
    throw new Error(`Invalid cookie name: ${name}`);
  }

  const rawValue = value === undefined || value === null ? '' : String(value);
  if (CONTROL_CHARS_RE.test(rawValue)) {
    throw new Error('Cookie value contains forbidden control characters');
  }

  const sameSite = normalizeSameSite(options.sameSite ?? 'Strict');
  const secure = resolveSecureFlag(options.req, options.secure);
  if (sameSite === 'None' && !secure) {
    throw new Error('SameSite=None cookies must also set the Secure attribute');
  }

  const httpOnly = options.httpOnly !== false;
  const cookiePath = assertSafeAttributeValue('Path', options.path ?? '/');
  const parts = [
    `${cookieName}=${encodeURIComponent(rawValue)}`,
    `Path=${cookiePath}`,
  ];

  if (options.domain) {
    parts.push(`Domain=${assertSafeAttributeValue('Domain', options.domain)}`);
  }
  if (httpOnly) {
    parts.push('HttpOnly');
  }
  parts.push(`SameSite=${sameSite}`);
  if (secure) {
    parts.push('Secure');
  }
  if (options.partitioned && secure) {
    parts.push('Partitioned');
  }
  if (options.priority && ['Low', 'Medium', 'High'].includes(options.priority)) {
    parts.push(`Priority=${options.priority}`);
  }

  if (options.maxAge !== undefined && options.maxAge !== null) {
    const maxAge = Number(options.maxAge);
    if (!Number.isFinite(maxAge) || maxAge <= 0) {
      parts.push('Max-Age=0');
      parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    } else {
      parts.push(`Max-Age=${Math.floor(maxAge)}`);
    }
  }

  return parts.join('; ');
}

function appendSetCookie(res, cookieStr) {
  if (!res || typeof res.setHeader !== 'function') return;
  const existing = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  if (existing) {
    const list = Array.isArray(existing) ? existing : [existing];
    res.setHeader('Set-Cookie', [...list, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', cookieStr);
  }
}

function setSecureCookie(res, req, name, value, options = {}) {
  const cookieStr = serializeCookie(name, value, { ...options, req });
  appendSetCookie(res, cookieStr);
  return cookieStr;
}

function clearSecureCookie(res, req, name, options = {}) {
  return setSecureCookie(res, req, name, '', { ...options, maxAge: 0 });
}

/**
 * Parse Cookie header safely into a null-prototype object,
 * blocking prototype pollution, control-char injection, and duplicate shadowing.
 */
function parseCookies(req) {
  const cookies = Object.create(null);
  const header = req?.headers?.cookie;
  if (!header || typeof header !== 'string') return cookies;
  if (header.length > MAX_COOKIE_HEADER_BYTES) return cookies;

  const parts = header.split(';');
  const limit = Math.min(parts.length, MAX_COOKIE_PAIRS);
  for (let i = 0; i < limit; i += 1) {
    const part = parts[i];
    const eq = part.indexOf('=');
    if (eq <= 0) continue;

    const key = part.slice(0, eq).trim();
    if (!COOKIE_NAME_RE.test(key) || FORBIDDEN_COOKIE_KEYS.has(key)) continue;
    if (Object.prototype.hasOwnProperty.call(cookies, key)) continue;

    const rawVal = part.slice(eq + 1).trim();
    let decoded = rawVal;
    try {
      decoded = decodeURIComponent(rawVal);
    } catch {
      decoded = rawVal;
    }
    if (CONTROL_CHARS_RE.test(decoded)) continue;
    cookies[key] = decoded;
  }

  return cookies;
}

module.exports = {
  isLoopbackHost,
  isHttpsRequest,
  resolveSecureFlag,
  serializeCookie,
  appendSetCookie,
  setSecureCookie,
  clearSecureCookie,
  parseCookies,
};
