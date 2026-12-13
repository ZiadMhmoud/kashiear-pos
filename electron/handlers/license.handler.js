const crypto = require('node:crypto');
const licenseService = require('../services/license.service');
const authService = require('../services/auth.service');
const { exportAllData, exportTableData, listExportableTables, previewExportableTable } = require('../services/export.service');
const { safeHandle } = require('./safeHandle');
const { trustedNowFor } = require('../services/licenseGuard.service');
const licenseCertificateService = require('../services/licenseCertificate.service');
const licenseClock = require('../services/licenseClock.service');

const VIEWER_TTL_MS = 15 * 60_000;
const MAX_VIEWER_SESSIONS = 20;
const viewerSessions = new Map();

function getSenderKey(event) {
  return event?.sender?.id ?? 'default';
}

function pruneViewerSessions(now = Date.now()) {
  for (const [token, entry] of viewerSessions.entries()) {
    if (entry.expiresAt <= now) viewerSessions.delete(token);
  }
  while (viewerSessions.size >= MAX_VIEWER_SESSIONS) {
    const oldest = viewerSessions.keys().next().value;
    if (oldest === undefined) break;
    viewerSessions.delete(oldest);
  }
}

function issueViewerToken(senderId) {
  const now = Date.now();
  pruneViewerSessions(now);
  const token = crypto.randomBytes(24).toString('hex');
  viewerSessions.set(token, { senderId, expiresAt: now + VIEWER_TTL_MS });
  return token;
}

function authorizeDataAccess(event, payload = {}, { issueToken = false } = {}) {
  const senderId = getSenderKey(event);
  const existingToken = typeof payload?.viewerToken === 'string' ? payload.viewerToken.trim() : '';
  if (existingToken) {
    const entry = viewerSessions.get(existingToken);
    const now = Date.now();
    if (entry && entry.senderId === senderId && entry.expiresAt > now) {
      entry.expiresAt = now + VIEWER_TTL_MS;
      return { viewerToken: existingToken };
    }
    if (!payload?.username && !payload?.password) {
      throw new Error('انتهت جلسة استعراض البيانات. أدخل بيانات المدير للمتابعة.');
    }
  }

  const { username, password } = payload || {};
  const { token, user } = authService.login(username, password, 'license-export', { remember: false });
  try {
    if (user.role !== 'admin' && !user.permissions?.includes('*')) {
      throw new Error('استعراض وتصدير البيانات متاح لمدير النظام فقط');
    }
    return { viewerToken: issueToken ? issueViewerToken(senderId) : null };
  } finally {
    authService.logout(token);
  }
}

function registerLicenseHandlers() {
  safeHandle('license:getStatus', async () => {
    const now = await trustedNowFor();
    return licenseService.getLicenseStatus(now);
  });

  safeHandle('license:activate', async (event, payload) => {
    // Older callers sent the key as a bare string; the object form carries the
    // accepted agreement version alongside it.
    const { key, acceptedEulaVersion } = typeof payload === 'string'
      ? { key: payload, acceptedEulaVersion: null }
      : (payload || {});
    const now = await trustedNowFor(key);
    // Check the key here first so the server is only asked to claim a genuine key for this machine.
    const checked = licenseService.verifyLicenseKey(key, undefined, now);
    if (!checked.valid) throw new Error(checked.reason || 'مفتاح التفعيل غير صحيح');
    await licenseClock.claimLicense(key);
    const result = licenseService.activateSoftware(key, now, { acceptedEulaVersion });
    viewerSessions.clear();

    // عند نجاح التفعيل، إنشاء ومزامنة شهادة الترخيص فوراً مع السحابة
    let certificate = null;
    try {
      certificate = licenseCertificateService.getCertificate();
      licenseCertificateService.syncCertificateToCloud(certificate).catch(() => {});
    } catch {}

    return {
      ...result,
      certificate,
    };
  });

  safeHandle('license:getCertificate', () => {
    return licenseCertificateService.getCertificate();
  });

  safeHandle('license:syncCertificate', async () => {
    return licenseCertificateService.syncCertificateToCloud();
  });

  // Is the licence server really reachable (not just a wifi icon)? Runs the cached check, so it costs at most one request a quarter hour.
  safeHandle('license:getConnection', async () => {
    try { await trustedNowFor(); } catch { /* the failure itself is what we report */ }
    // Online = a network card is up AND the licence server answered. Decided here, never by the browser's flag.
    const adapter = licenseClock.hasNetworkAdapter();
    if (adapter) await licenseClock.recheckIfFailed();
    const reachable = licenseClock.getReachability();
    return { adapter, reachable, online: adapter && reachable !== false, clockSkewMs: await licenseClock.getClockSkewMs() };
  });

  safeHandle('license:getAgreement', () => licenseService.getAgreement());

  // Open while the app is locked (LICENSE_EXEMPT_CHANNELS in safeHandle skips the license check),
  // so the owner can always browse and take their data out whether they renew or not.
  safeHandle('license:previewData', async (event, payload) => {
    const { viewerToken } = authorizeDataAccess(event, payload, { issueToken: true });
    const { db } = require('../database/db');
    const tables = listExportableTables(db).sort((a, b) => {
      const aHasRows = a.rowCount > 0 ? 0 : 1;
      const bHasRows = b.rowCount > 0 ? 0 : 1;
      return aHasRows - bHasRows || a.name.localeCompare(b.name);
    });
    const requested = typeof payload?.table === 'string' ? payload.table : '';
    const activeTable = tables.some((t) => t.name === requested)
      ? requested
      : (tables.find((t) => t.rowCount > 0)?.name || tables[0]?.name || null);

    const preview = activeTable
      ? previewExportableTable(db, activeTable, {
        search: payload?.search,
        page: payload?.page,
        pageSize: payload?.pageSize,
      })
      : null;

    return { viewerToken, tables, activeTable, preview };
  });

  safeHandle('license:exportTable', async (event, payload) => {
    authorizeDataAccess(event, payload);
    return exportTableData(payload?.table);
  });

  safeHandle('license:exportData', async (event, credentials) => {
    authorizeDataAccess(event, credentials);
    return exportAllData();
  });

  safeHandle('license:releaseDataPreview', async (event, viewerToken) => {
    const token = typeof viewerToken === 'string' ? viewerToken.trim() : '';
    const entry = token ? viewerSessions.get(token) : null;
    if (entry && entry.senderId === getSenderKey(event)) {
      viewerSessions.delete(token);
    }
    return { ok: true };
  });
}

module.exports = { registerLicenseHandlers };
