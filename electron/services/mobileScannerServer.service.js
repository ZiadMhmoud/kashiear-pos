'use strict';

const https = require('node:https');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { exec } = require('node:child_process');
const WebSocket = require('ws');

const { getOrCreateCert } = require('../security/sslCert');
const { captureHelmetHeaders } = require('../security/securityHeaders');
const { checkRateLimitWithInfo, getClientIp } = require('./rateLimiter');
const { logError, logWarn } = require('./logger.service');
const { renderMobileScannerHtml, renderMobileScannerScript } = require('../../shared/mobileScannerPage');

const ENV_PORT = process.env.FOX_MOBILE_SCANNER_PORT;
const PARSED_ENV_PORT = ENV_PORT !== undefined && ENV_PORT !== '' ? Number(ENV_PORT) : NaN;
const DEFAULT_PORT = Number.isInteger(PARSED_ENV_PORT) && PARSED_ENV_PORT >= 0 && PARSED_ENV_PORT <= 65535
  ? PARSED_ENV_PORT
  : 4495;
const ROUTE_PATTERN = /^\/s\/([A-Za-z0-9_-]{16,64})(?:\/(zxing\.min\.js|scanner\.js|scan|ping|ws))?\/?$/;
const MAX_SCAN_BODY_BYTES = 2048;
const MAX_WS_CLIENTS = 5;
const MAX_RECENT_SCANS = 15;
const SCAN_RATE_MAX = 120;
const SCAN_RATE_WINDOW_MS = 60_000;
const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// helmet needs an options object here; a plain string is silently ignored and its defaults apply.
const PAGE_CSP = {
  useDefaults: false,
  directives: {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'connect-src': ["'self'", 'wss:', 'https:'],
    'img-src': ["'self'", 'data:', 'blob:'],
    'media-src': ["'self'", 'blob:'],
    'frame-ancestors': ["'none'"],
  },
};
const SECURITY_PAGE_HEADERS = captureHelmetHeaders({ isHttps: true, contentSecurityPolicy: PAGE_CSP });
const SECURITY_JSON_HEADERS = captureHelmetHeaders({ isHttps: true });

const PAGE_HEADERS = {
  ...SECURITY_PAGE_HEADERS,
  'Content-Type': 'text/html; charset=utf-8',
  'X-Robots-Tag': 'noindex, nofollow',
};

const JS_HEADERS = {
  ...SECURITY_JSON_HEADERS,
  'Content-Type': 'application/javascript; charset=utf-8',
};

const JSON_HEADERS = {
  ...SECURITY_JSON_HEADERS,
  'Content-Type': 'application/json; charset=utf-8',
};

let server = null;
let wss = null;
let heartbeatTimer = null;
let activePort = null;
let startPromise = null;
let sessionToken = null;
let zxingBundleCache = null;

const connectedClients = new Map(); // socket -> device metadata
const httpClients = new Map(); // ip -> metadata, for phones whose WebSocket is blocked (iOS + self-signed cert)
const HTTP_CLIENT_TTL_MS = 15_000;
const recentScans = [];
const scanListeners = new Set();
const statusListeners = new Set();

function timingSafeEqualTokens(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateSessionToken() {
  return crypto.randomBytes(16).toString('base64url');
}

function ensureSessionToken() {
  if (!sessionToken) {
    sessionToken = generateSessionToken();
  }
  return sessionToken;
}

function getCandidateLanIps() {
  try {
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const [name, addrs] of Object.entries(nets)) {
      if (!Array.isArray(addrs)) continue;
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
          const isVirtual = /vethernet|vmware|virtualbox|docker|wsl|hyper-v|loopback|tailscale|zerotier/i.test(name);
          candidates.push({
            interface: name,
            address: addr.address,
            isVirtual,
          });
        }
      }
    }
    candidates.sort((a, b) => Number(a.isVirtual) - Number(b.isVirtual));
    return candidates;
  } catch {
    return [];
  }
}

function getStoreDisplayName() {
  try {
    const settingsService = require('./settings.service');
    const settings = settingsService.getSettings?.() || {};
    return settings.store_name || 'foxcloud POS';
  } catch {
    return 'foxcloud POS';
  }
}

function getZxingBundle() {
  if (zxingBundleCache) return zxingBundleCache;
  const bundlePath = path.join(__dirname, '..', '..', 'shared', 'vendor', 'zxing.min.js');
  zxingBundleCache = fs.readFileSync(bundlePath, 'utf8');
  return zxingBundleCache;
}

function normalizeBarcodePayload(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return [...String(raw)]
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .trim()
    .slice(0, 128);
}

function summarizeUserAgent(ua = '') {
  const str = String(ua || '');
  if (/iphone/i.test(str)) return 'iPhone';
  if (/ipad/i.test(str)) return 'iPad';
  if (/android/i.test(str)) return 'Android';
  if (/windows/i.test(str)) return 'Windows';
  if (/macintosh|mac os/i.test(str)) return 'Mac';
  return 'هاتف متصل';
}

function emitStatusChange() {
  const snapshot = buildStatusSnapshot();
  for (const listener of statusListeners) {
    try {
      listener(snapshot);
    } catch {}
  }
}

function emitScanEvent(scanRecord) {
  recentScans.unshift(scanRecord);
  if (recentScans.length > MAX_RECENT_SCANS) {
    recentScans.length = MAX_RECENT_SCANS;
  }
  for (const listener of scanListeners) {
    try {
      listener(scanRecord);
    } catch {}
  }
  emitStatusChange();
}

function isSameOriginPost(req) {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_SCAN_BODY_BYTES) {
        req.destroy();
        reject(new Error('too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('bad_json'));
      }
    });
    req.on('error', reject);
  });
}

function sendInvalidPage(res, asJson = false) {
  if (asJson) {
    res.writeHead(404, JSON_HEADERS);
    res.end(JSON.stringify({ error: 'رابط المسح غير صالح أو انتهت صلاحيته' }));
    return;
  }
  res.writeHead(404, PAGE_HEADERS);
  res.end(
    '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<body style="font:16px Tahoma,sans-serif;text-align:center;padding:60px 20px;background:#0f172a;color:#f8fafc">'
    + '<h2>رمز الربط غير صالح أو تم تغييره</h2><p style="color:#94a3b8">امسح رمز QR الجديد من شاشة الكاشير.</p></body></html>'
  );
}

async function handleHttpRequest(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'https://127.0.0.1').pathname;
  } catch {
    return sendInvalidPage(res, false);
  }

  const clientIp = getClientIp(req, { trustProxy: false });
  const match = ROUTE_PATTERN.exec(pathname);
  if (!match) {
    return sendInvalidPage(res, false);
  }

  const [, token, subRoute] = match;
  const activeToken = sessionToken;
  if (!activeToken || !timingSafeEqualTokens(token, activeToken)) {
    return sendInvalidPage(res, subRoute === 'scan');
  }

  if (!subRoute && method === 'GET') {
    const html = renderMobileScannerHtml({
      storeName: getStoreDisplayName(),
      basePath: `/s/${token}`,
    });
    res.writeHead(200, PAGE_HEADERS);
    res.end(html);
    return;
  }

  if (subRoute === 'zxing.min.js' && method === 'GET') {
    try {
      const js = getZxingBundle();
      res.writeHead(200, {
        ...JS_HEADERS,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(js);
    } catch (err) {
      logError('MobileScannerZxingBundle', err);
      res.writeHead(500, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'تعذر تحميل مكتبة قراءة الباركود' }));
    }
    return;
  }

  if (subRoute === 'scanner.js' && method === 'GET') {
    res.writeHead(200, JS_HEADERS);
    res.end(renderMobileScannerScript());
    return;
  }

  if (subRoute === 'ping' && method === 'POST') {
    if (!isSameOriginPost(req)) {
      res.writeHead(403, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'مصدر الطلب غير مصرح به' }));
      return;
    }
    const prev = httpClients.get(clientIp);
    httpClients.set(clientIp, {
      deviceId: `http-${clientIp}`,
      ip: clientIp,
      deviceName: summarizeUserAgent(req.headers['user-agent']),
      connectedAt: prev?.connectedAt || Date.now(),
      lastSeen: Date.now(),
      transport: 'http',
    });
    if (!prev) emitStatusChange();
    res.writeHead(200, JSON_HEADERS);
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (subRoute === 'scan' && method === 'POST') {
    if (!isSameOriginPost(req)) {
      res.writeHead(403, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'مصدر الطلب غير مصرح به' }));
      return;
    }

    const rate = await checkRateLimitWithInfo(`mobile-scanner:${clientIp}`, {
      max: SCAN_RATE_MAX,
      windowMs: SCAN_RATE_WINDOW_MS,
    });
    if (!rate.allowed) {
      res.writeHead(429, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'تم إرسال مسحات كثيرة جداً، انتظر لحظة' }));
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
      body = await readJsonBody(req);
    } catch {
      res.writeHead(400, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'بيانات المسح غير صالحة' }));
      return;
    }

    const barcode = normalizeBarcodePayload(body?.barcode);
    if (!barcode) {
      res.writeHead(400, JSON_HEADERS);
      res.end(JSON.stringify({ error: 'الباركود فارغ أو غير صالح' }));
      return;
    }

    const scanRecord = {
      scanId: String(body?.scanId || crypto.randomUUID()).slice(0, 64),
      barcode,
      format: String(body?.format || 'http').slice(0, 32),
      scannedAt: Date.now(),
      deviceName: summarizeUserAgent(req.headers['user-agent']),
      clientIp,
    };
    emitScanEvent(scanRecord);

    res.writeHead(200, JSON_HEADERS);
    res.end(JSON.stringify({ ok: true, barcode, scanId: scanRecord.scanId }));
    return;
  }

  sendInvalidPage(res, subRoute === 'scan');
}

function handleWebSocketConnection(socket, req) {
  const clientIp = getClientIp(req, { trustProxy: false });
  const deviceId = crypto.randomUUID();
  const deviceInfo = {
    deviceId,
    ip: clientIp,
    deviceName: summarizeUserAgent(req.headers['user-agent']),
    connectedAt: Date.now(),
    lastScanAt: null,
    scanCount: 0,
  };

  socket.isAlive = true;
  socket.deviceInfo = deviceInfo;
  connectedClients.set(socket, deviceInfo);
  emitStatusChange();

  socket.on('pong', () => {
    socket.isAlive = true;
  });

  socket.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'PING') {
        socket.send(JSON.stringify({ type: 'PONG', timestamp: Date.now() }));
        return;
      }
      if (msg.type === 'SCAN') {
        const rate = await checkRateLimitWithInfo(`mobile-scanner:${clientIp}`, {
          max: SCAN_RATE_MAX,
          windowMs: SCAN_RATE_WINDOW_MS,
        });
        if (!rate.allowed) {
          socket.send(JSON.stringify({
            type: 'SCAN_ACK',
            data: { status: 'error', message: 'تم تجاوز حد المسح المؤقت، انتظر لحظة' },
          }));
          return;
        }
        const barcode = normalizeBarcodePayload(msg.data?.barcode);
        if (!barcode) return;

        deviceInfo.lastScanAt = Date.now();
        deviceInfo.scanCount += 1;
        const scanRecord = {
          scanId: String(msg.data?.scanId || crypto.randomUUID()).slice(0, 64),
          barcode,
          format: String(msg.data?.format || 'ws').slice(0, 32),
          scannedAt: deviceInfo.lastScanAt,
          deviceId,
          deviceName: deviceInfo.deviceName,
          clientIp,
        };
        emitScanEvent(scanRecord);
      }
    } catch {
      // Ignore malformed client frames
    }
  });

  const cleanup = () => {
    if (connectedClients.delete(socket)) {
      emitStatusChange();
    }
  };

  socket.on('close', cleanup);
  socket.on('error', cleanup);
}

function pruneHttpClients() {
  let removed = false;
  const cutoff = Date.now() - HTTP_CLIENT_TTL_MS;
  for (const [ip, info] of httpClients) {
    if (info.lastSeen < cutoff) {
      httpClients.delete(ip);
      removed = true;
    }
  }
  return removed;
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (pruneHttpClients()) emitStatusChange();
    for (const socket of [...connectedClients.keys()]) {
      if (socket.isAlive === false) {
        connectedClients.delete(socket);
        try { socket.terminate(); } catch {}
        emitStatusChange();
        continue;
      }
      socket.isAlive = false;
      try { socket.ping(); } catch {}
    }
  }, 20_000);
  heartbeatTimer.unref?.();
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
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
  ensureSessionToken();
  if (server && activePort) return activePort;
  if (startPromise) return startPromise;

  startPromise = (async () => {
    const sslCreds = getOrCreateCert();
    const srv = https.createServer({ key: sslCreds.key, cert: sslCreds.cert }, (req, res) => {
      handleHttpRequest(req, res).catch((err) => {
        logError('MobileScannerRequest', err);
        if (!res.headersSent) {
          res.writeHead(500, JSON_HEADERS);
          res.end(JSON.stringify({ error: 'حدث خطأ غير متوقع' }));
        }
      });
    });

    srv.keepAliveTimeout = 60_000;
    srv.headersTimeout = 61_000;

    const wsServer = new WebSocket.Server({
      noServer: true,
      maxPayload: MAX_SCAN_BODY_BYTES,
    });

    wsServer.on('connection', (socket, req) => {
      handleWebSocketConnection(socket, req);
    });

    srv.on('upgrade', (req, socket, head) => {
      let pathname = '/';
      try {
        pathname = new URL(req.url || '/', 'https://127.0.0.1').pathname;
      } catch {
        socket.destroy();
        return;
      }

      const match = ROUTE_PATTERN.exec(pathname);
      if (!match || match[2] !== 'ws') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const token = match[1];
      if (!sessionToken || !timingSafeEqualTokens(token, sessionToken)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const hasBrowserOriginSignal = req.headers.origin !== undefined
        || String(req.headers['sec-fetch-site'] || '').trim().toLowerCase() === 'cross-site';
      if (hasBrowserOriginSignal && !isSameOriginPost(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      if (connectedClients.size >= MAX_WS_CLIENTS) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wsServer.handleUpgrade(req, socket, head, (ws) => {
        wsServer.emit('connection', ws, req);
      });
    });

    try {
      activePort = await listenOnPort(srv, DEFAULT_PORT);
    } catch {
      activePort = await listenOnPort(srv, 0);
    }

    server = srv;
    wss = wsServer;
    startHeartbeat();
    return activePort;
  })().finally(() => {
    startPromise = null;
  });

  return startPromise;
}

function buildStatusSnapshot(preferredIp = null) {
  pruneHttpClients();
  const token = sessionToken;
  const ips = getCandidateLanIps();
  const primaryIp = (preferredIp && ips.some((i) => i.address === preferredIp))
    ? preferredIp
    : (ips[0]?.address || '127.0.0.1');

  const isRunning = Boolean(server && activePort);
  const url = isRunning && token ? `https://${primaryIp}:${activePort}/s/${token}` : null;
  const localhostUrl = isRunning && token ? `https://localhost:${activePort}/s/${token}` : null;

  return {
    isRunning,
    port: activePort,
    primaryIp,
    ips: ips.map((entry) => ({
      ...entry,
      url: isRunning && token ? `https://${entry.address}:${activePort}/s/${token}` : null,
    })),
    url,
    localhostUrl,
    connectedCount: connectedClients.size + httpClients.size,
    connectedDevices: [...connectedClients.values(), ...httpClients.values()],
    recentScans: [...recentScans],
  };
}

async function getSessionWithQr(preferredIp = null) {
  await ensureStarted();
  const status = buildStatusSnapshot(preferredIp);
  let qrDataUrl = null;
  if (status.url) {
    qrDataUrl = await require('qrcode').toDataURL(status.url, {
      width: 280,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    });
  }
  return { ...status, qrDataUrl };
}

function disconnectAllClients(closeCode = 4001) {
  for (const socket of [...connectedClients.keys()]) {
    try {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'SESSION_REVOKED' }));
      }
      socket.close(closeCode, 'Session reset');
    } catch {
      try { socket.terminate(); } catch {}
    }
  }
  connectedClients.clear();
  httpClients.clear();
}

async function resetSessionToken(preferredIp = null) {
  disconnectAllClients(4001);
  sessionToken = generateSessionToken();
  recentScans.length = 0;
  emitStatusChange();
  return getSessionWithQr(preferredIp);
}

function ackScan({ scanId, barcode, status = 'ok', message = '' } = {}) {
  const payload = JSON.stringify({
    type: 'SCAN_ACK',
    data: {
      scanId: scanId || null,
      barcode: barcode || null,
      status: status === 'error' ? 'error' : 'ok',
      message: String(message || '').slice(0, 140),
    },
  });
  let delivered = 0;
  for (const socket of connectedClients.keys()) {
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(payload);
        delivered += 1;
      } catch (err) {
        logWarn('MobileScannerAck', err?.message || err);
      }
    }
  }
  return { ok: true, delivered };
}

function openWindowsFirewallPort() {
  const targetPort = activePort || DEFAULT_PORT;
  const numericPort = Number(targetPort);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
    return Promise.resolve({ success: false, message: 'رقم المنفذ غير صالح' });
  }

  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      return resolve({
        success: true,
        message: 'إعداد جدار حماية Windows متاح على نظام Windows فقط',
      });
    }

    const ruleName = `foxcloud POS Mobile Scanner HTTPS (${numericPort})`;
    const checkCmd = `netsh advfirewall firewall show rule name="${ruleName}"`;

    exec(checkCmd, (_checkErr, checkStdout) => {
      if (checkStdout && checkStdout.includes(ruleName)) {
        return resolve({
          success: true,
          alreadyConfigured: true,
          message: `منفذ كاميرا الموبايل (${numericPort}) مفتوح بالفعل في جدار الحماية.`,
        });
      }

      const addArgs = `advfirewall firewall add rule name="${ruleName}" dir=in action=allow protocol=TCP localport=${numericPort} profile=private,domain`;
      exec(`netsh ${addArgs}`, (err, _stdout, stderr) => {
        if (!err && (!stderr || !stderr.includes('elevation'))) {
          return resolve({
            success: true,
            message: `تم فتح المنفذ ${numericPort} في جدار الحماية بنجاح.`,
          });
        }

        const escapedArgs = addArgs.replace(/"/g, '\\"');
        const elevatedCmd = `powershell -Command "Start-Process netsh -ArgumentList '${escapedArgs}' -Verb RunAs -Wait"`;
        exec(elevatedCmd, (elevatedErr) => {
          if (elevatedErr) {
            resolve({
              success: false,
              message: 'تعذر فتح المنفذ تلقائياً (يتطلب صلاحية المسؤول): ' + elevatedErr.message,
            });
          } else {
            resolve({
              success: true,
              message: `تم فتح المنفذ ${numericPort} في جدار الحماية بنجاح!`,
            });
          }
        });
      });
    });
  });
}

function onBarcodeScanned(listener) {
  if (typeof listener !== 'function') return () => {};
  scanListeners.add(listener);
  return () => scanListeners.delete(listener);
}

function onStatusChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

async function stop() {
  stopHeartbeat();
  disconnectAllClients(1000);
  const currentWss = wss;
  const currentServer = server;
  wss = null;
  server = null;
  activePort = null;

  if (currentWss) {
    try { currentWss.close(); } catch {}
  }

  if (currentServer) {
    await new Promise((resolve) => {
      currentServer.closeIdleConnections?.();
      currentServer.close(() => resolve());
    });
  }
  emitStatusChange();
  return { isRunning: false, connectedCount: 0 };
}

module.exports = {
  ensureStarted,
  getSessionWithQr,
  resetSessionToken,
  buildStatusSnapshot,
  ackScan,
  openWindowsFirewallPort,
  onBarcodeScanned,
  onStatusChanged,
  stop,
  handleHttpRequest,
  getCandidateLanIps,
};
