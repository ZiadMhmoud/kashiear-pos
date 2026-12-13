'use strict';

const sanitizeHtml = require('sanitize-html');

const MAX_SANITIZE_PASSES = 5;
const MAX_OBJECT_DEPTH = 20;
const MAX_TEXT_SCAN_LEN = 100_000;

const PROTO_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PRESERVED_FIELD_RE = /^(?:password|currentPassword|newPassword|oldPassword|confirmPassword|passcode|pin|token|csrfToken|accessToken|refreshToken|jwt|secret|apiKey|privateKey|publicKey|licenseKey|signature|password_hash|passwordHash|salt|iv|tag|hash|ciphertext|encrypted|dataUrl|logoDataUrl|imageBase64|fileData|base64|contentBase64)$/i;
const SAFE_RASTER_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const DANGEROUS_URI_RE = /(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/gi;

const STRIP_ALL_HTML_OPTIONS = {
  allowedTags: [],
  allowedAttributes: {},
  disallowedTagsMode: 'discard',
};

function decodeBasicEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Strip all HTML tags/scripts/event handlers using sanitize-html with fixed-point
 * convergence so nested/entity-encoded bypasses cannot survive.
 */
function sanitizePlainText(value) {
  if (typeof value !== 'string') return '';
  if (SAFE_RASTER_DATA_URL_RE.test(value.trim())) {
    return value.trim();
  }
  if (value.length > MAX_TEXT_SCAN_LEN) {
    return value.replace(DANGEROUS_URI_RE, '');
  }

  let current = value;
  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass += 1) {
    const stripped = sanitizeHtml(current, STRIP_ALL_HTML_OPTIONS).replace(DANGEROUS_URI_RE, '');
    const decoded = decodeBasicEntities(stripped).replace(DANGEROUS_URI_RE, '');
    if (decoded === current) {
      current = decoded;
      break;
    }
    current = decoded;
  }

  // Final verification pass: if tag-like syntax remains after decoding, return the strict sanitized output.
  if (/<[a-z!/]/i.test(current)) {
    return sanitizeHtml(current, STRIP_ALL_HTML_OPTIONS).replace(DANGEROUS_URI_RE, '');
  }
  return current.replace(DANGEROUS_URI_RE, '');
}

/**
 * Sanitize an HTML fragment while keeping only safe formatting tags.
 */
function sanitizeRichHtml(value, options = {}) {
  if (typeof value !== 'string') return '';
  return sanitizeHtml(value, {
    disallowedTagsMode: 'discard',
    ...options,
  });
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively sanitize strings inside objects/arrays while dropping prototype-pollution
 * keys and preserving passwords, cryptographic tokens, and safe raster data URLs.
 */
function sanitizeInputValue(value, { keyName = '', depth = 0 } = {}) {
  if (depth > MAX_OBJECT_DEPTH) return value;

  if (typeof value === 'string') {
    if (keyName && PRESERVED_FIELD_RE.test(keyName)) {
      return value;
    }
    return sanitizePlainText(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeInputValue(item, { depth: depth + 1 }));
  }

  if (isPlainObject(value)) {
    const clean = {};
    for (const key of Object.keys(value)) {
      if (PROTO_POLLUTION_KEYS.has(key)) continue;
      clean[key] = sanitizeInputValue(value[key], { keyName: key, depth: depth + 1 });
    }
    return clean;
  }

  return value;
}

/**
 * Express middleware using sanitize-html to sanitize req.body, req.query, and req.params.
 */
function xssSanitizerMiddleware() {
  return (req, _res, next) => {
    if (req.body && typeof req.body === 'object') {
      req.body = sanitizeInputValue(req.body);
    }
    if (req.query && typeof req.query === 'object') {
      const sanitizedQuery = sanitizeInputValue(req.query);
      for (const key of Object.keys(req.query)) delete req.query[key];
      Object.assign(req.query, sanitizedQuery);
    }
    if (req.params && typeof req.params === 'object') {
      const sanitizedParams = sanitizeInputValue(req.params);
      for (const key of Object.keys(req.params)) delete req.params[key];
      Object.assign(req.params, sanitizedParams);
    }
    next();
  };
}

module.exports = {
  sanitizePlainText,
  sanitizeRichHtml,
  sanitizeInputValue,
  xssSanitizerMiddleware,
};
