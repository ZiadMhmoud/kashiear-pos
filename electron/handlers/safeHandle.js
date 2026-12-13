const { logWarn, logError } = require('../services/logger.service');
const { ipcMain } = require('electron');
const authService = require('../services/auth.service');
const { getPermissionForChannel, isWorkshopChannel } = require('../security/permissions');
const { evaluateAccessControl, MAC_LEVELS } = require('../../shared/accessControlEngine');
const { requireActiveLicense } = require('../services/licenseGuard.service');
const {
  checkActionRateLimit,
  normalizeActionPath,
  tryAcquireRequestSlot,
  HIGH_VOLUME_ACTIONS,
} = require('../services/rateLimiter');

const MUTATING_ACTION = /^(add|create|update|delete|remove|save|process|open|close|record|change|reset|import|restore|transfer|adjust|count|sync|submit|approve|reject|reschedule|cancel|receive|pay|activate|deactivate|generate|start|stop|set|toggle|assign|mark|clear|void|archive|complete|convert|reorder|move|anonymize|selectAttachment|checkIn|checkOut|clockIn|clockOut)/i;

// Handlers by channel, so the LAN server can run the same code for a terminal.
const registry = new Map();
function getRegisteredHandler(channel) {
  return registry.get(channel) || null;
}

function getRateLimitedAction(channel, args) {
  if (channel === 'auth:login' || channel === 'central:login') return 'POST /auth/login';
  if (channel === 'central:request') {
    const request = args[0];
    const method = String(request?.method || 'GET').toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return null;
    // Shared handlers are limited by channel on the host, where reads are POST too.
    if (String(request?.route || '').startsWith('/api/ipc/')) return null;
    if (HIGH_VOLUME_ACTIONS.has(`${method} ${normalizeActionPath(request?.route)}`)) return null;
    return `${method} ${request?.route || '/'}`;
  }

  if (HIGH_VOLUME_ACTIONS.has(channel)) return null;
  const action = channel.split(':').pop() || '';
  return MUTATING_ACTION.test(action) ? channel : null;
}

function notifyRateLimit(event, retryAfterMs, action, reason = 'rate_limit') {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed?.()) return;
  sender.send('system:rateLimitBlocked', { retryAfterMs, action, reason });
}

/**
 * Register an IPC handler with predictable error shape and optional declarative schema validation.
 * Never expose implementation details or non-Error thrown values to the renderer.
 *
 * Usage:
 * safeHandle('channel:name', handler);
 * OR
 * safeHandle('channel:name', schema, handler);
 */
// Read-only LAN info the login screen and the connection badge poll (status, counts, this PC's own IPs). Treated as restricted admin traffic, a cashier or the login screen
// would trip the tamper path (forced logout + critical audit row) on every poll.
const PUBLIC_STATUS_CHANNELS = new Set(['lan:getRealtimeStatus', 'lan:getStatus', 'lan:getLocalIps']);
// License channels that must stay reachable while the app is locked (activation, status/connection checks, agreement, and data export/preview).
const LICENSE_EXEMPT_CHANNELS = new Set([
  'app:getUpdateStatus',
  'app:checkForUpdate',
  'app:installUpdate',
  'app:getReleaseHistory',
  'license:getStatus',
  'license:activate',
  'license:getConnection',
  'license:getAgreement',
  'license:exportData',
  'license:previewData',
  'license:exportTable',
  'license:releaseDataPreview',
]);

function safeHandle(channel, schemaOrHandler, maybeHandler, options = {}) {
  const hasSchema = typeof maybeHandler === 'function';
  const schema = hasSchema ? schemaOrHandler : null;
  const handler = hasSchema ? maybeHandler : schemaOrHandler;
  if (!hasSchema && maybeHandler && typeof maybeHandler === 'object') {
    options = maybeHandler;
  }

  registry.set(channel, { handler, schema, options });

  ipcMain.handle(channel, async (event, ...args) => {
    const releaseSlot = tryAcquireRequestSlot();
    if (!releaseSlot) {
      notifyRateLimit(event, 1000, channel, 'server_busy');
      throw new Error('الخادم مشغول حاليًا، يرجى المحاولة بعد لحظات.');
    }

    try {
      if (!LICENSE_EXEMPT_CHANNELS.has(channel)) {
        await requireActiveLicense(event);
      }

      if (schema && typeof schema.validate === 'function') {
        const payload = args[0];
        schema.validate(payload);
      }
      const action = getRateLimitedAction(channel, args);
      if (action) {
        const session = authService.getCurrentSession(event?.sender?.id);
        const identity = session?.id != null ? `user:${session.id}` : `window:${event?.sender?.id ?? 'default'}`;
        const result = await checkActionRateLimit(identity, action);
        if (!result.allowed) {
          const error = new Error('تم إيقاف هذه العملية مؤقتًا بسبب تكرار المحاولة. يرجى الانتظار قبل إعادة المحاولة.');
          error.code = 'RATE_LIMITED';
          error.retryAfterMs = result.retryAfterMs;
          throw error;
        }
      }
      if (channel.startsWith('auth:') || channel.startsWith('central:') || channel.startsWith('license:') || PUBLIC_STATUS_CHANNELS.has(channel)) {
        return await handler(event, ...args);
      }

      const session = authService.getCurrentSession(event?.sender?.id);
      const result = await authService.runWithSession(session, async () => {
        // Enforce Unified Access Control (DAC, MAC, ABAC, Rule-BAC)
        const rawPrefix = channel.split(':')[0] || '';
        const resourcePrefix = isWorkshopChannel(channel) ? 'autoWorkshop' : rawPrefix;
        const actionName = channel.split(':')[1] || 'execute';
        const requiredPermission = getPermissionForChannel(channel, args);
        const isRestrictedAdmin = [
          'users', 'roles', 'salaries', 'settings', 'backup', 'export',
          'enterprise', 'audit', 'lan', 'webhooks', 'license', 'payroll'
        ].includes(resourcePrefix);
        const isConfidential = [
          'appointments', 'customers', 'crm', 'commissions', 'cases', 'courts',
          'reports', 'gymTraining', 'autoWorkshop', 'salon', 'purchases', 'suppliers', 'inventory'
        ].includes(resourcePrefix);

        const resourceMeta = {
          type: isRestrictedAdmin ? 'admin_settings' : resourcePrefix,
          channel,
          action: actionName,
          requiredPermission,
          classification: isRestrictedAdmin
            ? MAC_LEVELS.RESTRICTED
            : isConfidential
              ? MAC_LEVELS.CONFIDENTIAL
              : MAC_LEVELS.INTERNAL,
        };

        // No session is plain "not logged in" (requirePermission below reports it); only a logged-in user can be accused of tampering.
        const acResult = !session ? { allowed: true } : evaluateAccessControl({
          subject: session,
          resource: resourceMeta,
          action: actionName,
          environment: {
            hour: new Date().getHours(),
          },
        });

        if (!acResult.allowed) {
          const accessErr = new Error(acResult.reason || 'غير مصرح لك بتنفيذ هذا الإجراء');
          accessErr.code = acResult.breach ? 'PERMISSION_DENIED' : 'FORBIDDEN';
          accessErr.model = acResult.model;
          throw accessErr;
        }

        if (typeof options.authorize === 'function') {
          await options.authorize(event, ...args);
          return handler(event, ...args);
        }

        const permission = requiredPermission;
        return await authService.runWithPermission(permission, async () => {
          authService.requirePermission(permission);
          return handler(event, ...args);
        });
      });
      return result;
    } catch (error) {
      const isPermissionViolation = error && (
        error.message === 'غير مصرح لك بتنفيذ هذا الإجراء'
        || error.code === 'PERMISSION_DENIED'
        || error.code === 'FORBIDDEN'
      );

      if (isPermissionViolation) {
        require('../services/errorReporter.service').report('security:permission_breach', `channel ${channel}`);
        // 1. Rollback active database transaction immediately
        try {
          const { db } = require('../database/db');
          if (db && db.inTransaction) {
            db.prepare('ROLLBACK').run();
            logWarn(`[AccessControl/Rollback] Active transaction rolled back due to permission breach on ${channel}`);
          }
        } catch (rbErr) {
          logError('[AccessControl/Rollback] Error during rollback:', rbErr.message);
        }

        // 2. Invalidate and delete JWT session token
        const callerId = event?.sender?.id ?? 'default';
        const session = authService.getCurrentSession(callerId);
        try {
          authService.logout(callerId);
        } catch (loErr) {
          logWarn('[AccessControl/Logout] Error during token revocation:', loErr.message);
        }

        // 3. Notify the renderer window immediately to kick the user out to login
        if (event?.sender && !event.sender.isDestroyed?.()) {
          event.sender.send('auth:securityBreach', {
            reason: 'unauthorized_channel_access',
            channel,
            username: session?.username,
            role: session?.role,
            message: 'تم إنهاء الجلسة وحذف رمز الـ JWT وتطبيق Rollback لمحاولة إجراء غير مصرح به.'
          });
        }

        // 4. Record critical audit log
        try {
          require('../services/audit.service').logAction({
            actionType: 'security_violation',
            title: 'محاولة عبث / وصول غير مصرح بالقناة',
            details: `المستخدم (${session?.username || 'مجهول'} - دور: ${session?.role || 'غير محدد'}) حاول تنفيذ إجراء على (${channel}) دون امتلاك الصلاحية المطلوبة. تم إنهاء الجلسة وحذف التوكن وتطبيق Rollback.`,
            userId: session?.id,
            username: session?.username,
            severity: 'critical'
          });
        } catch {}
      }

      const message = error instanceof Error && error.message
        ? error.message
        : 'حدث خطأ غير متوقع';
      if (error?.code === 'RATE_LIMITED' || error?.code === 'SERVER_BUSY') {
        notifyRateLimit(
          event,
          error.retryAfterMs,
          error.action || channel,
          error.code === 'SERVER_BUSY' ? 'server_busy' : 'rate_limit'
        );
      }
      throw new Error(message);
    } finally {
      releaseSlot();
    }
  });
}

module.exports = { safeHandle, getRegisteredHandler, getRateLimitedAction };
