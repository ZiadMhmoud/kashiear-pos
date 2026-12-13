'use strict';

const crypto = require('node:crypto');
const { renderTrackingHtml } = require('../../shared/trackingPage');
const { sanitizeTrackingSnapshot, isSnapshotExpired } = require('../../shared/trackingSnapshotSchema');
const {
  checkPublicTrackingLimit,
  recordPublicTrackingMiss,
  sendRateLimitResponse,
  getClientIp,
} = require('./rateLimiter');

const { captureHelmetHeaders } = require('../security/securityHeaders');

const DEVICE_PATTERN = /^[0-9a-f]{64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const KEY_PATTERN = /^[0-9a-f]{32,128}$/;
const MAX_TRACK_BYTES = 1_500_000;
const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const MAX_SSE_CLIENTS_PER_TOKEN = 20;
const MAX_SSE_PER_IP = 5;
const MAX_TOTAL_SSE_CLIENTS = 500;
const SSE_MAX_LIFETIME_MS = 30 * 60 * 1000;
const sseClients = new Map();
const sseIpCounts = new Map();
let totalSseClients = 0;

// Only stores SHA-256 token_hash (never plaintext customer tokens) + sanitized customer snapshot + expires_at.
const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS central_tracking_pages (
    token_hash TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    key_hash TEXT NOT NULL,
    data JSONB NOT NULL,
    decision TEXT CHECK (decision IS NULL OR decision IN ('approve', 'decline')),
    expires_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  ALTER TABLE central_tracking_pages ADD COLUMN IF NOT EXISTS token_hash TEXT;
  ALTER TABLE central_tracking_pages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'central_tracking_pages' AND column_name = 'token') THEN
      ALTER TABLE central_tracking_pages DROP CONSTRAINT IF EXISTS central_tracking_pages_pkey;
      ALTER TABLE central_tracking_pages DROP COLUMN token;
    END IF;
  END $$;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_central_tracking_token_hash
    ON central_tracking_pages (token_hash) WHERE token_hash IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_central_tracking_updated
    ON central_tracking_pages (updated_at);
`;

const SECURITY_HEADERS = captureHelmetHeaders({ isHttps: false, contentSecurityPolicy: false });

const PAGE_HEADERS = {
  ...SECURITY_HEADERS,
  'Content-Type': 'text/html; charset=utf-8',
  'X-Robots-Tag': 'noindex, nofollow',
};

const JSON_HEADERS = {
  ...SECURITY_HEADERS,
  'Content-Type': 'application/json; charset=utf-8',
};

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

function sendNotFound(res, asJson = false) {
  if (asJson) {
    return sendJson(res, 404, { error: 'الرابط غير صحيح أو انتهت صلاحيته' });
  }
  res.writeHead(404, PAGE_HEADERS);
  res.end(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<body style="font:16px Tahoma,sans-serif;text-align:center;padding:60px 20px;background:#FFF6EA;color:#2A1D14" dir="rtl">'
    + '<h2>الرابط غير صحيح أو انتهت صلاحيته</h2><p>تواصل مع الورشة للحصول على رابط جديد.</p></body>'
  );
}

function sendExpired(res, asJson = false) {
  if (asJson) {
    return sendJson(res, 410, { error: 'انتهت صلاحية رابط المتابعة', expired: true });
  }
  res.writeHead(410, PAGE_HEADERS);
  res.end(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<body style="font:16px Tahoma,sans-serif;text-align:center;padding:60px 20px;background:#FFF6EA;color:#2A1D14" dir="rtl">'
    + '<h2>انتهت صلاحية رابط المتابعة</h2><p>تواصل مع الورشة للحصول على رابط جديد.</p></body>'
  );
}

function registerSseClient(tokenHash, clientIp, res) {
  const ipCount = sseIpCounts.get(clientIp) || 0;
  if (totalSseClients >= MAX_TOTAL_SSE_CLIENTS || ipCount >= MAX_SSE_PER_IP) return false;
  let set = sseClients.get(tokenHash);
  if (!set) {
    set = new Set();
    sseClients.set(tokenHash, set);
  }
  if (set.size >= MAX_SSE_CLIENTS_PER_TOKEN) return false;
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Connection': 'keep-alive',
  });
  res.write('retry: 3000\n\n');
  set.add(res);
  totalSseClients += 1;
  sseIpCounts.set(clientIp, ipCount + 1);
  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* handled on close */ }
  }, 20_000);
  const maxLifetime = setTimeout(() => {
    try { res.end(); } catch { /* ignore */ }
  }, SSE_MAX_LIFETIME_MS);
  heartbeat.unref?.();
  maxLifetime.unref?.();
  res.once('close', () => {
    clearInterval(heartbeat);
    clearTimeout(maxLifetime);
    if (set.delete(res)) {
      totalSseClients = Math.max(0, totalSseClients - 1);
      const curIp = sseIpCounts.get(clientIp) || 1;
      if (curIp <= 1) sseIpCounts.delete(clientIp);
      else sseIpCounts.set(clientIp, curIp - 1);
    }
    if (set.size === 0) sseClients.delete(tokenHash);
  });
  return true;
}

function pushSseUpdate(tokenHash, data) {
  const set = sseClients.get(tokenHash);
  if (!set || set.size === 0) return;
  const msg = `event: update\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try { res.write(msg); } catch { /* ignore */ }
  }
}

function pushSseExpired(tokenHash) {
  const set = sseClients.get(tokenHash);
  if (!set || set.size === 0) return;
  for (const res of [...set]) {
    try {
      res.write('event: expired\ndata: {}\n\n');
      res.end();
    } catch { /* ignore */ }
  }
  sseClients.delete(tokenHash);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        const err = new Error('too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isSameOriginPost(req) {
  if (String(req.headers['sec-fetch-site'] || '').trim().toLowerCase() === 'cross-site') {
    return false;
  }
  const peer = String(req.socket?.remoteAddress || '');
  const trustProxy = LOOPBACK_ADDRS.has(peer);
  const forwardedHost = trustProxy ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() : '';
  const effectiveHost = (forwardedHost || String(req.headers.host || '')).toLowerCase();
  if (!effectiveHost) return false;

  const checkHeaderUrl = (raw) => {
    try {
      const parsed = new URL(raw);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.host.toLowerCase() === effectiveHost;
    } catch {
      return false;
    }
  };

  if (req.headers.origin) return checkHeaderUrl(req.headers.origin);
  if (req.headers.referer) return checkHeaderUrl(req.headers.referer);
  return false;
}

function isRowExpired(row, data, nowMs = Date.now()) {
  if (row?.expires_at) {
    const expMs = new Date(row.expires_at).getTime();
    if (Number.isFinite(expMs) && expMs <= nowMs) return true;
  }
  return isSnapshotExpired(data, nowMs);
}

/**
 * Handle public tracking viewer routes (/t/:token...) and workshop sync routes (/api/track/:token...).
 * Stores only token_hash (SHA-256) in PostgreSQL and enforces strict field allowlisting + expiry.
 */
async function handleCentralTrackingRequest({ req, res, pathname, method, queryRead, queryWrite, ensureTrackingSchema }) {
  const publicMatch = /^\/t\/([^/]+)(?:\/(data|decision|stream))?\/?$/.exec(pathname);
  const apiMatch = /^\/api\/track\/([^/]+)(?:\/(decision))?\/?$/.exec(pathname);
  if (!publicMatch && !apiMatch) return false;

  const clientIp = getClientIp(req, { trustProxy: true });
  const routeKind = apiMatch ? 'sync' : (publicMatch?.[2] === 'decision' && method === 'POST' ? 'decision' : 'read');
  const limitInfo = await checkPublicTrackingLimit('central-tracking', clientIp, routeKind);
  if (sendRateLimitResponse(res, limitInfo)) {
    return true;
  }

  if (publicMatch) {
    const [, token, subRoute] = publicMatch;
    if (!TOKEN_PATTERN.test(token)) {
      const miss = await recordPublicTrackingMiss('central-tracking', clientIp);
      if (!miss.allowed && sendRateLimitResponse(res, miss)) return true;
      sendNotFound(res, Boolean(subRoute && subRoute !== 'stream'));
      return true;
    }
    const tokenHash = sha256Hex(token);
    await ensureTrackingSchema();

    const result = await queryRead(
      `SELECT data, decision, expires_at, updated_at
       FROM central_tracking_pages
       WHERE token_hash = $1 AND updated_at > CURRENT_TIMESTAMP - INTERVAL '90 days'
       LIMIT 1`,
      [tokenHash]
    );
    const row = result.rows?.[0];
    if (!row) {
      const miss = await recordPublicTrackingMiss('central-tracking', clientIp);
      if (!miss.allowed && sendRateLimitResponse(res, miss)) return true;
      sendNotFound(res, Boolean(subRoute && subRoute !== 'stream'));
      return true;
    }

    const rawParsed = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    if (isRowExpired(row, rawParsed)) {
      sendExpired(res, Boolean(subRoute && subRoute !== 'stream'));
      return true;
    }

    const data = sanitizeTrackingSnapshot({
      ...rawParsed,
      expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : rawParsed?.expires_at,
      updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : rawParsed?.updated_at,
      ...(row.decision ? { decision: row.decision } : {}),
    }, { includeDecision: true });

    if (!subRoute && method === 'GET') {
      const html = renderTrackingHtml(data, {
        pollUrl: `/t/${token}/data`,
        decisionUrl: `/t/${token}/decision`,
      });
      res.writeHead(200, PAGE_HEADERS);
      res.end(html);
      return true;
    }

    if (subRoute === 'data' && method === 'GET') {
      sendJson(res, 200, data);
      return true;
    }

    if (subRoute === 'stream' && method === 'GET') {
      if (!registerSseClient(tokenHash, clientIp, res)) {
        sendJson(res, 429, { error: 'تم تجاوز الحد الأقصى لاتصالات المتابعة المباشرة' });
      }
      return true;
    }

    if (subRoute === 'decision' && method === 'POST') {
      if (!isSameOriginPost(req)) {
        sendJson(res, 403, { error: 'مصدر الطلب غير مصرح به' });
        return true;
      }
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        sendJson(res, 415, { error: 'يجب إرسال البيانات بصيغة JSON' });
        return true;
      }
      let body;
      try {
        body = JSON.parse((await readRawBody(req, 4096)) || '{}');
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: 'بيانات الطلب غير صالحة' });
        return true;
      }
      const decision = body?.decision;
      if (decision !== 'approve' && decision !== 'decline') {
        sendJson(res, 400, { error: 'القرار غير صالح' });
        return true;
      }
      if (data?.order?.status !== 'awaiting_approval') {
        sendJson(res, 409, { error: 'الطلب لم يعد بانتظار الموافقة' });
        return true;
      }
      if (row.decision) {
        sendJson(res, 200, { ok: true, decision: row.decision });
        return true;
      }
      await queryWrite(
        'UPDATE central_tracking_pages SET decision = $1, updated_at = CURRENT_TIMESTAMP WHERE token_hash = $2 AND decision IS NULL',
        [decision, tokenHash]
      );
      pushSseUpdate(tokenHash, { ...data, decision, updated_at: new Date().toISOString() });
      sendJson(res, 200, { ok: true, decision });
      return true;
    }

    sendNotFound(res, Boolean(subRoute && subRoute !== 'stream'));
    return true;
  }

  // Workshop desktop -> Central server API (/api/track/:token...)
  const [, token, subRoute] = apiMatch;
  if (!TOKEN_PATTERN.test(token)) {
    sendJson(res, 400, { error: 'رمز المتابعة غير صالح' });
    return true;
  }
  const tokenHash = sha256Hex(token);
  await ensureTrackingSchema();

  let rawBody;
  try {
    rawBody = await readRawBody(req, MAX_TRACK_BYTES);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { error: 'حجم البيانات يتجاوز الحد المسموح' });
    return true;
  }

  let body;
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    sendJson(res, 400, { error: 'صيغة JSON غير صالحة' });
    return true;
  }

  const device = String(body?.device || '');
  const key = String(body?.key || '');
  if (!DEVICE_PATTERN.test(device) || !KEY_PATTERN.test(key)) {
    sendJson(res, 400, { error: 'معرف الجهاز ومفتاح الربط مطلوبان' });
    return true;
  }
  const keyHash = sha256Hex(key);

  if (!subRoute && method === 'PUT') {
    const rawData = body?.data;
    if (!rawData || typeof rawData !== 'object' || !rawData.order?.number) {
      sendJson(res, 400, { error: 'بيانات أمر الشغل مطلوبة' });
      return true;
    }
    const existingRes = await queryRead('SELECT key_hash, decision FROM central_tracking_pages WHERE token_hash = $1 LIMIT 1', [tokenHash]);
    const existing = existingRes.rows?.[0];
    if (existing && existing.key_hash !== keyHash) {
      sendJson(res, 403, { error: 'غير مصرح بتحديث هذا الرابط' });
      return true;
    }

    // Strict allowlist before storing in DB: purchase cost, profit, and internal notes are stripped.
    const cleanData = sanitizeTrackingSnapshot(rawData, { includeDecision: false });
    const expiresAtIso = cleanData.expires_at || null;
    const keepDecision = cleanData.order?.status === 'awaiting_approval';

    await queryWrite(
      `INSERT INTO central_tracking_pages (token_hash, device_id, key_hash, data, decision, expires_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, NULL, $5, CURRENT_TIMESTAMP)
       ON CONFLICT (token_hash) DO UPDATE SET
         device_id = EXCLUDED.device_id,
         data = EXCLUDED.data,
         expires_at = EXCLUDED.expires_at,
         decision = CASE WHEN $6 THEN central_tracking_pages.decision ELSE NULL END,
         updated_at = CURRENT_TIMESTAMP`,
      [tokenHash, device, keyHash, JSON.stringify(cleanData), expiresAtIso, keepDecision]
    );
    await queryWrite("DELETE FROM central_tracking_pages WHERE updated_at < CURRENT_TIMESTAMP - INTERVAL '90 days' OR (expires_at IS NOT NULL AND expires_at < CURRENT_TIMESTAMP - INTERVAL '1 day')");

    if (isSnapshotExpired(cleanData)) {
      pushSseExpired(tokenHash);
    } else {
      pushSseUpdate(tokenHash, {
        ...cleanData,
        updated_at: new Date().toISOString(),
        ...(keepDecision && existing?.decision ? { decision: existing.decision } : {}),
      });
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (!subRoute && method === 'DELETE') {
    const existingRes = await queryRead('SELECT key_hash FROM central_tracking_pages WHERE token_hash = $1 LIMIT 1', [tokenHash]);
    const existing = existingRes.rows?.[0];
    if (!existing) {
      sendJson(res, 404, { error: 'الرابط غير موجود' });
      return true;
    }
    if (existing.key_hash !== keyHash) {
      sendJson(res, 403, { error: 'غير مصرح بحذف هذا الرابط' });
      return true;
    }
    await queryWrite('DELETE FROM central_tracking_pages WHERE token_hash = $1', [tokenHash]);
    pushSseExpired(tokenHash);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (subRoute === 'decision' && method === 'POST') {
    const existingRes = await queryRead('SELECT key_hash, decision FROM central_tracking_pages WHERE token_hash = $1 LIMIT 1', [tokenHash]);
    const existing = existingRes.rows?.[0];
    if (!existing) {
      sendJson(res, 404, { error: 'الرابط غير موجود' });
      return true;
    }
    if (existing.key_hash !== keyHash) {
      sendJson(res, 403, { error: 'غير مصرح بقراءة القرار' });
      return true;
    }
    if (body?.consume) {
      await queryWrite('UPDATE central_tracking_pages SET decision = NULL WHERE token_hash = $1', [tokenHash]);
    }
    sendJson(res, 200, { decision: existing.decision || null });
    return true;
  }

  sendJson(res, 404, { error: 'المسار غير موجود' });
  return true;
}

module.exports = {
  SCHEMA_SQL,
  handleCentralTrackingRequest,
};
