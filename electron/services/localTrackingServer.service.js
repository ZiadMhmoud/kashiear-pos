'use strict';

const https = require('node:https');
const os = require('node:os');
const repo = require('../repositories/autoWorkshop.repository');
const { getOrCreateCert } = require('../security/sslCert');
const { captureHelmetHeaders } = require('../security/securityHeaders');
const {
  checkPublicTrackingLimit,
  recordPublicTrackingMiss,
  sendRateLimitResponse,
  getClientIp,
} = require('./rateLimiter');
const { renderTrackingHtml } = require('../../shared/trackingPage');
const { sanitizeTrackingSnapshot } = require('../../shared/trackingSnapshotSchema');

const DEFAULT_PORT = Number(process.env.FOX_LOCAL_TRACKING_PORT) || 4490;
const TOKEN_PATTERN = /^\/t\/([A-Za-z0-9_-]{16,64})(?:\/(data|decision|stream))?\/?$/;
const MAX_DECISION_BODY_BYTES = 4096;
const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const MAX_SSE_CLIENTS_PER_TOKEN = 20;
const MAX_SSE_PER_IP = 5;
const MAX_TOTAL_SSE_CLIENTS = 100;
const sseClients = new Map();
const sseIpCounts = new Map();
let totalSseClients = 0;

const SECURITY_RESPONSE_HEADERS = captureHelmetHeaders({ isHttps: true, contentSecurityPolicy: false });

const PAGE_HEADERS = {
  ...SECURITY_RESPONSE_HEADERS,
  'Content-Type': 'text/html; charset=utf-8',
  'X-Robots-Tag': 'noindex, nofollow',
};

const JSON_HEADERS = {
  ...SECURITY_RESPONSE_HEADERS,
  'Content-Type': 'application/json; charset=utf-8',
};

let server = null;
let activePort = null;
let activeCertFingerprint = null;
let startPromise = null;

function getPrimaryLanIp() {
  try {
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const [name, addrs] of Object.entries(nets)) {
      if (!Array.isArray(addrs)) continue;
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
          const isVirtual = /vethernet|vmware|virtualbox|docker|wsl|hyper-v/i.test(name);
          candidates.push({ address: addr.address, isVirtual });
        }
      }
    }
    candidates.sort((a, b) => Number(a.isVirtual) - Number(b.isVirtual));
    return candidates[0]?.address || null;
  } catch {
    return null;
  }
}

function sendNotFound(res, asJson = false) {
  if (asJson) {
    res.writeHead(404, JSON_HEADERS);
    res.end(JSON.stringify({ error: 'الرابط غير صحيح أو انتهت صلاحيته' }));
    return;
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
    res.writeHead(410, JSON_HEADERS);
    res.end(JSON.stringify({ error: 'انتهت صلاحية رابط المتابعة', expired: true }));
    return;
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
    ...SECURITY_RESPONSE_HEADERS,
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
  heartbeat.unref?.();
  res.once('close', () => {
    clearInterval(heartbeat);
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

function notifyTokenUpdated(tokenHash, buildFn) {
  const set = sseClients.get(tokenHash);
  if (!set || set.size === 0) return;
  let payload;
  try {
    payload = JSON.stringify(sanitizeTrackingSnapshot(buildFn(), { includeDecision: false }));
  } catch {
    return;
  }
  const msg = `event: update\ndata: ${payload}\n\n`;
  for (const res of set) {
    try { res.write(msg); } catch { /* ignore */ }
  }
}

function notifyTokenRevoked(tokenHash) {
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

function isSameOriginPost(req) {
  if (String(req.headers['sec-fetch-site'] || '').trim().toLowerCase() === 'cross-site') {
    return false;
  }
  const peer = String(req.socket?.remoteAddress || '');
  const trustProxy = LOOPBACK_ADDRS.has(peer);
  const forwardedHost = trustProxy ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() : '';
  const host = (forwardedHost || String(req.headers.host || '')).toLowerCase();
  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      return parsed.protocol === 'https:' && parsed.host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (referer) {
    try {
      const parsed = new URL(referer);
      return parsed.protocol === 'https:' && parsed.host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return false;
}

function readDecisionBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_DECISION_BODY_BYTES) {
        req.destroy();
        reject(new Error('too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

async function handleRequest(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'https://127.0.0.1').pathname;
  } catch {
    return sendNotFound(res);
  }

  const clientIp = getClientIp(req, { trustProxy: true });
  const match = TOKEN_PATTERN.exec(pathname);
  const routeKind = match?.[2] === 'decision' && method === 'POST' ? 'decision' : 'read';
  const limitInfo = await checkPublicTrackingLimit('local-tracking', clientIp, routeKind);
  if (sendRateLimitResponse(res, limitInfo, 'تم تجاوز الحد المسموح من المحاولات، حاول بعد لحظات')) {
    return;
  }

  if (!match) {
    const miss = await recordPublicTrackingMiss('local-tracking', clientIp);
    if (!miss.allowed && sendRateLimitResponse(res, miss, 'تم تجاوز الحد المسموح من المحاولات، حاول بعد لحظات')) return;
    return sendNotFound(res);
  }

  const [, token, subRoute] = match;
  const lookup = repo.getTrackingLookupByToken(token);
  if (!lookup) {
    const miss = await recordPublicTrackingMiss('local-tracking', clientIp);
    if (!miss.allowed && sendRateLimitResponse(res, miss, 'تم تجاوز الحد المسموح من المحاولات، حاول بعد لحظات')) return;
    return sendNotFound(res, Boolean(subRoute && subRoute !== 'stream'));
  }
  if (repo.isTrackingRowExpired(lookup)) return sendExpired(res, Boolean(subRoute && subRoute !== 'stream'));

  const orderId = lookup.id;
  const tokenHash = lookup.tracking_token_hash || repo.hashToken(token);
  const tracking = require('./tracking.service');

  if (!subRoute && method === 'GET') {
    const data = sanitizeTrackingSnapshot(tracking.buildSnapshot(orderId), { includeDecision: false });
    const html = renderTrackingHtml(data, {
      pollUrl: `/t/${token}/data`,
      decisionUrl: `/t/${token}/decision`,
    });
    res.writeHead(200, PAGE_HEADERS);
    res.end(html);
    return;
  }

  if (subRoute === 'data' && method === 'GET') {
    const data = sanitizeTrackingSnapshot(tracking.buildSnapshot(orderId), { includeDecision: false });
    res.writeHead(200, JSON_HEADERS);
    res.end(JSON.stringify(data));
    return;
  }

  if (subRoute === 'stream' && method === 'GET') {
    if (!registerSseClient(tokenHash, clientIp, res)) {
      res.writeHead(429, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'تم تجاوز الحد الأقصى لاتصالات المتابعة المباشرة' }));
    }
    return;
  }

  if (subRoute === 'decision' && method === 'POST') {
    if (!isSameOriginPost(req)) {
      res.writeHead(403, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'مصدر الطلب غير مصرح به' }));
      return;
    }
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      res.writeHead(415, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'يجب إرسال البيانات بصيغة JSON' }));
      return;
    }

    let body;
    try {
      body = await readDecisionBody(req);
    } catch {
      res.writeHead(400, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'بيانات الطلب غير صالحة' }));
      return;
    }
    const decision = body?.decision;
    if (decision !== 'approve' && decision !== 'decline') {
      res.writeHead(400, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'القرار غير صالح' }));
      return;
    }
    const applied = tracking.recordCustomerDecision(orderId, decision);
    if (!applied) {
      res.writeHead(409, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'الطلب لم يعد بانتظار الموافقة' }));
      return;
    }
    res.writeHead(200, JSON_HEADERS);
    res.end(JSON.stringify({ ok: true, decision }));
    return;
  }

  sendNotFound(res, Boolean(subRoute));
}

function listenOnPort(srv, port) {
  return new Promise((resolve, reject) => {
    const onErr = (err) => {
      srv.removeListener('listening', onListen);
      reject(err);
    };
    const onListen = () => {
      srv.removeListener('error', onErr);
      resolve(srv.address().port);
    };
    srv.once('error', onErr);
    srv.once('listening', onListen);
    srv.listen(port, '0.0.0.0');
  });
}

async function ensureStarted() {
  if (server && activePort) return activePort;
  if (startPromise) return startPromise;

  startPromise = (async () => {
    const sslCreds = getOrCreateCert();
    const srv = https.createServer({ key: sslCreds.key, cert: sslCreds.cert }, (req, res) => {
      handleRequest(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500, JSON_HEADERS);
          res.end(JSON.stringify({ error: 'حدث خطأ غير متوقع' }));
        }
      });
    });
    srv.keepAliveTimeout = 60_000;
    srv.headersTimeout = 61_000;

    try {
      activePort = await listenOnPort(srv, DEFAULT_PORT);
    } catch {
      // If DEFAULT_PORT is already occupied by another process, bind cleanly to an ephemeral port.
      activePort = await listenOnPort(srv, 0);
    }
    server = srv;
    activeCertFingerprint = sslCreds.fingerprint256;
    return activePort;
  })().finally(() => {
    startPromise = null;
  });

  return startPromise;
}

function getRunningLanServerPort() {
  try {
    const status = require('./lanServer.service').getStatus();
    if (status?.isRunning && status.httpsPort) return status.httpsPort;
  } catch { /* ignore when lanServer is not loaded */ }
  return null;
}

function getLocalUrls(token) {
  // Prefer the Master LAN HTTPS server if running, otherwise use the dedicated HTTPS tracking server.
  const lanServerPort = getRunningLanServerPort();
  const port = lanServerPort || activePort;
  if (!port || !token) {
    return { port: port || null, localhostUrl: null, lanUrl: null };
  }
  const lanIp = getPrimaryLanIp();
  const localhostUrl = `https://localhost:${port}/t/${token}`;
  const lanUrl = lanIp ? `https://${lanIp}:${port}/t/${token}` : localhostUrl;
  return { port, localhostUrl, lanUrl };
}

function getActiveCertFingerprint() {
  return activeCertFingerprint;
}

function stop() {
  for (const [, set] of sseClients) {
    for (const res of set) {
      try { res.end(); } catch { /* ignore */ }
    }
  }
  sseClients.clear();
  const srv = server;
  server = null;
  activePort = null;
  activeCertFingerprint = null;
  if (!srv) return Promise.resolve();
  return new Promise((resolve) => {
    srv.closeIdleConnections?.();
    srv.close(() => resolve());
  });
}

module.exports = {
  ensureStarted,
  handleRequest,
  getLocalUrls,
  getPrimaryLanIp,
  getActiveCertFingerprint,
  notifyTokenUpdated,
  notifyTokenRevoked,
  stop,
};
