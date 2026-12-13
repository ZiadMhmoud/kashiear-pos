// Tamper-evident security & database encryption audit log.
// Writes HMAC-chained JSONL entries to <userDataDir>/logs/security-audit.log (works even if shop.db fails to open)
// and queues critical/operational events into <userDataDir>/logs/.pending-audit.jsonl so they are synced into
// cashier_audit_logs and Admin notifications once the database is ready.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LOG_DIR_NAME = 'logs';
const LOG_FILE_NAME = 'security-audit.log';
const PENDING_FILE_NAME = '.pending-audit.jsonl';
const CHAIN_SECRET = 'foxcloud-security-audit-chain-v1:c71e84a2f5903d6b18e4a9c02d73f615';
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function resolveDefaultUserDataDir() {
  if (process.env.FOX_USER_DATA_DIR) return path.resolve(process.env.FOX_USER_DATA_DIR);
  if (process.env.FOX_E2E_USER_DATA_DIR) return path.resolve(process.env.FOX_E2E_USER_DATA_DIR);
  try {
    const { app } = require('electron');
    if (app?.getPath) return app.getPath('userData');
  } catch {}
  const devDataDir = path.join(__dirname, '..', '..', 'data');
  if (fs.existsSync(devDataDir)) return devDataDir;
  return path.join(process.env.APPDATA || __dirname, 'kashiear');
}

function getLogPaths(userDataDir) {
  const base = userDataDir ? path.resolve(userDataDir) : resolveDefaultUserDataDir();
  if (!base || base === ':memory:') return null;
  const logsDir = path.join(base, LOG_DIR_NAME);
  return {
    base,
    logsDir,
    logFile: path.join(logsDir, LOG_FILE_NAME),
    pendingFile: path.join(logsDir, PENDING_FILE_NAME),
  };
}

function deriveChainKey(baseDir) {
  return crypto.createHmac('sha256', CHAIN_SECRET).update(path.resolve(baseDir).toLowerCase()).digest();
}

function readLastSignature(logFile) {
  if (!fs.existsSync(logFile)) return 'GENESIS';
  try {
    const content = fs.readFileSync(logFile, 'utf8').trimEnd();
    if (!content) return 'GENESIS';
    const lastLine = content.slice(content.lastIndexOf('\n') + 1);
    const parsed = JSON.parse(lastLine);
    return typeof parsed?.sig === 'string' && parsed.sig ? parsed.sig : 'BROKEN';
  } catch {
    return 'BROKEN';
  }
}

function signEntry(baseDir, payload) {
  return crypto
    .createHmac('sha256', deriveChainKey(baseDir))
    .update(JSON.stringify(payload))
    .digest('hex');
}

function rotateIfLarge(logFile) {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG_BYTES) {
      fs.renameSync(logFile, `${logFile}.1`);
    }
  } catch {}
}

function recordSecurityEvent({
  event,
  title,
  severity = 'info',
  details = null,
  userDataDir = null,
  queueForDb = true,
} = {}) {
  if (!event) return null;
  // Skip automatic writes during unit tests unless a specific test directory was passed.
  if (process.env.NODE_ENV === 'test' && !userDataDir && !process.env.FOX_USER_DATA_DIR) {
    return null;
  }

  const paths = getLogPaths(userDataDir);
  if (!paths) return null;

  try {
    fs.mkdirSync(paths.logsDir, { recursive: true });
    rotateIfLarge(paths.logFile);

    const prev = readLastSignature(paths.logFile);
    const payload = {
      ts: new Date().toISOString(),
      event: String(event),
      title: title ? String(title) : String(event),
      severity: ['info', 'warning', 'critical'].includes(severity) ? severity : 'info',
      user: process.env.USERNAME || process.env.USER || 'unknown',
      host: os.hostname(),
      details: details && typeof details === 'object' ? details : (details ?? null),
      prev,
    };
    const entry = { ...payload, sig: signEntry(paths.base, payload) };
    fs.appendFileSync(paths.logFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });

    if (queueForDb) {
      fs.appendFileSync(paths.pendingFile, `${JSON.stringify(payload)}\n`, { mode: 0o600 });
    }
    return entry;
  } catch {
    return null;
  }
}

function verifySecurityLogChain(userDataDir = null) {
  const paths = getLogPaths(userDataDir);
  if (!paths || !fs.existsSync(paths.logFile)) {
    return { valid: true, entries: 0, tamperedAt: null };
  }

  const lines = fs.readFileSync(paths.logFile, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);

  let expectedPrev = 'GENESIS';
  for (let i = 0; i < lines.length; i += 1) {
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      return { valid: false, entries: lines.length, tamperedAt: i + 1, reason: 'invalid_json' };
    }
    const { sig, ...payload } = parsed;
    if (payload.prev !== expectedPrev) {
      return { valid: false, entries: lines.length, tamperedAt: i + 1, reason: 'broken_chain' };
    }
    if (signEntry(paths.base, payload) !== sig) {
      return { valid: false, entries: lines.length, tamperedAt: i + 1, reason: 'bad_signature' };
    }
    expectedPrev = sig;
  }

  return { valid: true, entries: lines.length, tamperedAt: null };
}

function flushToDbAudit({ userDataDir = null, auditService, notificationsService } = {}) {
  const paths = getLogPaths(userDataDir);
  if (!paths) return { flushed: 0, tampered: false };

  const verification = verifySecurityLogChain(paths.base);
  const items = [];
  if (!verification.valid) {
    items.push({
      ts: new Date().toISOString(),
      event: 'security_log_tampered',
      title: 'تم رصد تعديل أو تلف في سجل الأمان',
      severity: 'critical',
      details: verification,
    });
  }

  if (fs.existsSync(paths.pendingFile)) {
    const raw = fs.readFileSync(paths.pendingFile, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { items.push(JSON.parse(line)); } catch {}
    }
  }

  if (items.length === 0) return { flushed: 0, tampered: !verification.valid };

  let flushed = 0;
  for (const item of items) {
    try {
      if (auditService?.logAction) {
        auditService.logAction({
          actionType: item.event,
          title: item.title || item.event,
          details: item.details ? JSON.stringify({ ...item.details, ts: item.ts, osUser: item.user }) : null,
          severity: item.severity === 'critical' ? 'danger' : item.severity,
          userId: 0,
          username: 'أمان النظام',
        });
        flushed += 1;
      }
      if ((item.severity === 'critical' || item.severity === 'warning') && notificationsService?.notify) {
        notificationsService.notify({
          type: item.severity === 'critical' ? 'danger' : 'warning',
          title: 'تنبيه أمان قاعدة البيانات',
          message: item.title || item.event,
          dedupeKey: `sec:${item.event}:${String(item.ts || '').slice(0, 13)}`,
        });
      }
    } catch {
      // Best effort: never block app startup on audit flush
    }
  }

  try {
    if (fs.existsSync(paths.pendingFile)) fs.unlinkSync(paths.pendingFile);
  } catch {}

  return { flushed, tampered: !verification.valid };
}

module.exports = {
  recordSecurityEvent,
  verifySecurityLogChain,
  flushToDbAudit,
  getLogPaths,
};
