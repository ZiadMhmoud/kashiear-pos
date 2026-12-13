/**
 * Kashiear POS - Modular Express REST API Server
 * Exposes all backend services via local HTTP and HTTPS REST endpoints.
 */

require('dotenv').config();
const https = require('node:https');

const { isProduction, createHelmetMiddleware } = require('./electron/security/securityHeaders');
const { isHttpsRequest } = require('./electron/security/cookiePolicy');

// -------------------------------------------------------------
// Security Gate:
// api-server.js is an HTTP/REST debugging & development tool only.
// It is STRICTLY FORBIDDEN and blocked from starting in production.
// -------------------------------------------------------------
const isProd = process.env.NODE_ENV === 'production' || isProduction();
if (isProd && require.main === module) {
  console.error('\n[SECURITY ERROR] api-server.js cannot be executed in production environment!');
  console.error('[SECURITY ERROR] Port 5000/5001 is closed in production to prevent local/network exposure.');
  console.error('[SECURITY ERROR] All production application communication is strictly isolated to Electron IPC.\n');
  process.exit(1);
}

const express = require('express');
const { applyCorsPolicy } = require('./electron/security/corsPolicy');
const { xssSanitizerMiddleware } = require('./electron/security/inputSanitizer');
const { csrfProtection, csrfTokenHandler } = require('./electron/security/csrfProtection');

// Database initialization & unified migrations
const { runAllMigrations, closeDatabase } = require('./electron/database/db');
runAllMigrations();

// Services
const authService = require('./electron/services/auth.service');
const { getPermissionForApi } = require('./electron/security/permissions');
const {
  applyRateLimitHeaders,
  checkRateLimitWithInfo,
  checkRequestActionRateLimit,
  getClientIp,
  tryAcquireRequestSlot,
} = require('./electron/services/rateLimiter');
const resilienceService = require('./electron/services/resilience.service');

// Routes aggregator
const apiRoutes = require('./routes');

// Start resilience backbone
resilienceService.startSystemBackbone().catch((err) => {
  console.error('Failed to start resilience workers:', err.message);
});

const app = express();
app.disable('x-powered-by');

const helmetHttpMiddleware = createHelmetMiddleware({ isHttps: false });
const helmetHttpsMiddleware = createHelmetMiddleware({ isHttps: true });
app.use((req, res, next) => {
  const isHttps = isHttpsRequest(req);
  const helmetMiddleware = isHttps ? helmetHttpsMiddleware : helmetHttpMiddleware;
  helmetMiddleware(req, res, (err) => {
    if (err) return next(err);
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
});

// -------------------------------------------------------------
// Middleware: CORS
// -------------------------------------------------------------
app.use((req, res, next) => {
  if (!applyCorsPolicy(req, res)) {
    return res.status(403).json({ error: 'هذا المصدر غير مسموح له بالاتصال بالخادم' });
  }
  if (req.method === 'OPTIONS') {
    return;
  }
  next();
});

app.use((req, res, next) => {
  const releaseSlot = tryAcquireRequestSlot();
  if (!releaseSlot) {
    res.set('Retry-After', '1');
    return res.status(503).json({ error: 'الخادم مشغول حاليًا، يرجى المحاولة بعد لحظات' });
  }
  res.once('finish', releaseSlot);
  res.once('close', releaseSlot);
  next();
});

// -------------------------------------------------------------
// Middleware: JSON-Only Body Parser with 2MB limit (Prevents Form CSRF & Memory Exhaustion / DoS)
// -------------------------------------------------------------
app.use((req, res, next) => {
  const method = String(req.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method)) {
    const contentType = String(req.headers['content-type'] || '').trim().toLowerCase();
    const hasBodyHeaders = Boolean(req.headers['content-length'] && req.headers['content-length'] !== '0')
      || Boolean(req.headers['transfer-encoding']);
    if ((contentType || hasBodyHeaders) && !/^application\/([a-z0-9.+-]+\+)?json\b/.test(contentType)) {
      return res.status(415).json({ error: 'يجب إرسال البيانات بصيغة JSON' });
    }
  }
  next();
});
app.use(express.json({ limit: '2mb' }));

// -------------------------------------------------------------
// Middleware: XSS Input Sanitizer (sanitize-html)
// -------------------------------------------------------------
app.use(xssSanitizerMiddleware());

// -------------------------------------------------------------
// Middleware: Strict Anti-CSRF Protection
// Non-Bearer requests (e.g., login) strictly require a valid HMAC CSRF token (no X-Requested-With bypass).
// -------------------------------------------------------------
const nonBearerCsrf = csrfProtection({ strict: true });
const bearerCsrf = csrfProtection({ strict: false });
app.use((req, res, next) => {
  const hasBearer = /^Bearer\s+\S+/.test(String(req.headers?.authorization || ''));
  return (hasBearer ? bearerCsrf : nonBearerCsrf)(req, res, next);
});

// -------------------------------------------------------------
// Middleware: Rate Limiter
// -------------------------------------------------------------
app.use(async (req, res, next) => {
  const clientIp = getClientIp(req);
  try {
    const limitInfo = await checkRateLimitWithInfo(`express-api:${clientIp}`);
    applyRateLimitHeaders(res, limitInfo);
    if (!limitInfo.allowed) {
      res.set('Retry-After', String(Math.max(1, Math.ceil(limitInfo.resetMs / 1000))));
      return res.status(429).json({
        error: 'تم تجاوز الحد الأقصى للطلبات (Rate Limit Exceeded). يرجى المحاولة بعد قليل.',
        retryAfterMs: limitInfo.resetMs,
      });
    }
    next();
  } catch (err) {
    console.error('Rate limiter error:', err);
    next();
  }
});

// -------------------------------------------------------------
// Root & Health Discovery Endpoints
// -------------------------------------------------------------
const rootHandler = (req, res) => {
  res.json({
    status: 'online',
    name: 'Kashiear POS REST API (Express)',
    version: '2.0.0',
    endpoints: [
      'POST /api/auth/login',
      'POST /api/auth/logout',
      'GET  /api/auth/session',
      'GET  /api/auth/csrf-token',
      'GET  /api/auth/profile',
      'PUT  /api/auth/profile',
      'GET  /api/products',
      'POST /api/products',
      'GET  /api/products/barcode/:barcode',
      'GET  /api/categories',
      'POST /api/sales',
      'GET  /api/sales/:id',
      'GET  /api/shifts/current',
      'POST /api/shifts/open',
      'POST /api/shifts/close',
      'POST /api/shifts/expenses',
      'GET  /api/shifts/kpis',
      'GET  /api/shifts',
      'GET  /api/returns/find-sale/:saleId',
      'POST /api/returns/process',
      'GET  /api/returns/recent',
      'GET  /api/customers',
      'POST /api/customers',
      'GET  /api/suppliers',
      'POST /api/suppliers',
      'GET  /api/purchases',
      'POST /api/purchases',
      'POST /api/purchases/payment',
      'GET  /api/reports?period=today',
      'GET  /api/notifications',
      'GET  /api/settings',
      'GET  /api/system/health',
    ],
  });
};

// Root Discovery Endpoint - Requires Bearer JWT
const requireRootAuth = (req, res, next) => {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  if (!token) {
    return res.status(401).json({ error: 'رمز الدخول (Bearer Token) مطلوب للوصول إلى الخادم' });
  }
  const session = authService.getCurrentSession(token);
  if (!session) {
    return res.status(401).json({ error: 'رمز الدخول غير صالح أو منتهي الصلاحية' });
  }
  req.user = session;
  req.token = token;
  next();
};

app.get('/', requireRootAuth, rootHandler);
app.get('/api', requireRootAuth, rootHandler);
app.get('/api/csrf-token', csrfTokenHandler);

// -------------------------------------------------------------
// Middleware: Security & Permissions Guard for /api
// -------------------------------------------------------------
app.use('/api', (req, res, next) => {
  // 1. استثناء المسارات العامة (تسجيل الدخول وفحص رمز CSRF فقط)
  if (
    (req.path === '/auth/login' && req.method === 'POST') ||
    req.path === '/auth/csrf-token' ||
    req.path === '/csrf-token'
  ) {
    return next();
  }

  // 2. التحقق من وجود Bearer Token
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  if (!token) {
    return res.status(401).json({ error: 'رمز الدخول (Bearer Token) مطلوب' });
  }

  // 3. التحقق من التوكن واسترجاع الجلسة الحية للمستخدم
  const session = authService.getCurrentSession(token);
  if (!session) {
    return res.status(401).json({ error: 'رمز الدخول غير صالح أو منتهي الصلاحية' });
  }

  // إرفاق بيانات المستخدم في الطلب للاستخدام في المسارات اللاحقة
  req.user = session;
  req.token = token;

  // 4. فحص الصلاحيات المقيدة في خريطة الصلاحيات
  // runWithSession يجعل الخدمات ترى جلسة صاحب التوكن بدل الجلسة الافتراضية المحفوظة
  const permission = getPermissionForApi(`/api${req.path}`, req.method.toUpperCase());
  return authService.runWithSession(session, () => authService.runWithPermission(permission, () => {
    if (permission) {
      try {
        authService.requirePermission(permission, token);
      } catch (err) {
        // Rollback active database transaction immediately
        try {
          const { db } = require('./electron/database/db');
          if (db && db.inTransaction) {
            db.prepare('ROLLBACK').run();
            console.warn(`[AccessControl/Rollback] HTTP Transaction rolled back due to permission breach on ${req.path}`);
          }
        } catch {}

        // Revoke token immediately
        try {
          authService.logout(token);
        } catch {}

        // Log critical audit
        try {
          require('./electron/services/audit.service').logAction({
            actionType: 'security_violation',
            title: 'محاولة عبث عبر REST API',
            details: `المستخدم (${session?.username || 'مجهول'}) حاول الوصول للمسار (${req.path}) بدون الصلاحية (${permission}). تم تطبيق Rollback وإلغاء الـ JWT فوراً.`,
            userId: session?.id,
            username: session?.username,
            severity: 'critical'
          });
        } catch {}

        return res.status(403).json({
          error: 'تم إنهاء الجلسة وحذف رمز الـ JWT وتطبيق Rollback لمحاولة إجراء غير مصرح به.',
          breach: true
        });
      }
    }
    // المسارات غير المقيدة بصلاحية محددة يسمح بها طالما أن المستخدم مسجل دخول
    next();
  }));
});

app.use('/api', async (req, res, next) => {
  try {
    const actionLimit = await checkRequestActionRateLimit(req, req.user?.id);
    if (actionLimit && !actionLimit.allowed) {
      res.set('Retry-After', String(Math.ceil(actionLimit.retryAfterMs / 1000)));
      return res.status(429).json({
        error: 'تم إيقاف هذه العملية مؤقتًا بسبب تكرار المحاولة. يرجى الانتظار قبل إعادة المحاولة.',
        retryAfterMs: actionLimit.retryAfterMs,
      });
    }
    next();
  } catch (error) {
    next(error);
  }
});

// -------------------------------------------------------------
// Mount Modular API Routes
// -------------------------------------------------------------
app.use('/api', apiRoutes);

// -------------------------------------------------------------
// 404 Route Not Found Handler
// -------------------------------------------------------------
app.use((req, res) => {
  res.status(404).json({ error: `Endpoint '${req.method} ${req.originalUrl}' not found` });
});

// -------------------------------------------------------------
// Centralized Error Handling Middleware
// -------------------------------------------------------------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('API Error:', err.message);
  const statusCode = err.statusCode || (err.message && err.message.includes('صلاحية') ? 403 : 400);
  // Database/engine errors expose table and column names: the client gets a generic message.
  const internal = /^SQLITE_|^SqliteError/.test(String(err.code || err.name));
  res.status(internal ? 500 : statusCode).json({ error: internal ? 'حدث خطأ داخلي في الخادم' : (err.message || 'Internal Server Error') });
});

// -------------------------------------------------------------
// Server Lifecycle & Graceful Shutdown
// -------------------------------------------------------------
const PORT       = Number(process.env.PORT)       || 5000;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 5001;
const HOST       = '127.0.0.1';

let httpServer = null;
let httpsServer = null;

// Only start the network listener if NOT in production AND explicitly launched
const shouldListen = !isProd && (require.main === module || process.env.ENABLE_DEV_API_SERVER === 'true');

if (shouldListen) {
  // HTTP Server (local tools / backward compat / dev debugging only)
  httpServer = app.listen(PORT, HOST, () => {
    console.log(`\n======================================================`);
    console.log(`[DEV/DEBUG ONLY] Kashiear POS REST API Server is running!`);
    console.log(`  HTTP  -> http://${HOST}:${PORT}`);
    console.log(`  HTTPS -> https://${HOST}:${HTTPS_PORT}`);
    console.log(`  JWT Auth is ENFORCED on all endpoints.`);
    console.log(`======================================================\n`);
  });

  // HTTPS Server
  try {
    const { getOrCreateCert } = require('./electron/security/sslCert');
    const sslCreds = getOrCreateCert();
    httpsServer = https
      .createServer({ key: sslCreds.key, cert: sslCreds.cert }, app)
      .listen(HTTPS_PORT, HOST, () => {
        console.log(`[API] HTTPS listening on https://${HOST}:${HTTPS_PORT}`);
      });
  } catch (err) {
    console.error('[API] HTTPS unavailable:', err.message);
  }
} else if (isProd) {
  console.log('[SECURITY] api-server network listening is DISABLED in production environment.');
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    const forceExitTimer = setTimeout(() => process.exit(1), 5000).unref();
    const shutdown = async () => {
      try {
        await resilienceService.shutdownSystemBackbone();
        closeDatabase();
        process.exitCode = 0;
      } catch (err) {
        console.error('[API] Graceful shutdown failed:', err);
        process.exitCode = 1;
      } finally {
        clearTimeout(forceExitTimer);
      }
    };

    const servers = [httpServer, httpsServer].filter(Boolean);
    Promise.all(servers.map((server) => new Promise((resolve) => {
      server.close((err) => {
        if (err) console.error('[API] Server close failed:', err);
        resolve();
      });
    }))).then(shutdown);
  });
}

module.exports = app;