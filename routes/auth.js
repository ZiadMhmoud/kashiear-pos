const express = require('express');
const router = express.Router();
const authService = require('../electron/services/auth.service');
const { generateCsrfToken, csrfTokenHandler } = require('../electron/security/csrfProtection');
const { checkActionRateLimit } = require('../electron/services/rateLimiter');
const {
  validateExpress,
  loginBodySchema,
  personalProfileBodySchema,
} = require('../electron/validators/zod');

router.get('/auth/csrf-token', csrfTokenHandler);

router.get('/auth/profile', (req, res, next) => {
  try {
    authService.requireAuth();
    res.json({ profile: authService.getMyProfile() });
  } catch (err) {
    next(err);
  }
});

router.put('/auth/profile', validateExpress({ body: personalProfileBodySchema }), (req, res, next) => {
  try {
    authService.requireAuth();
    res.json({ profile: authService.saveMyProfile(req.body) });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/login', validateExpress({ body: loginBodySchema }), async (req, res, next) => {
  try {
    const { username, password } = req.body;
    const normalizedUser = String(username || '').trim().toLowerCase();
    if (normalizedUser) {
      const accountLimit = await checkActionRateLimit(`account:${normalizedUser}`, 'POST /api/auth/login');
      if (!accountLimit.allowed) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(accountLimit.retryAfterMs / 1000))));
        return res.status(429).json({
          error: 'تم إيقاف تسجيل الدخول لهذا الحساب مؤقتًا بسبب كثرة المحاولات',
          retryAfterMs: accountLimit.retryAfterMs,
        });
      }
    }
    // لا نستخدم المستدعي الافتراضي حتى لا يُحفظ توكن الـ API كجلسة افتراضية مشتركة
    const session = authService.login(username, password, 'rest-api');
    const csrfToken = typeof req.csrfToken === 'function' ? req.csrfToken(session?.id) : generateCsrfToken(session?.id);
    res.setHeader('X-CSRF-Token', csrfToken);
    res.json({ success: true, session, csrfToken });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/logout', (req, res, next) => {
  try {
    authService.logout(req.token);
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
});

router.get('/auth/session', (req, res, next) => {
  try {
    res.json({ session: authService.getCurrentSession() });
  } catch (err) {
    next(err);
  }
});

router.get('/users', (req, res, next) => {
  try {
    authService.requireAdmin(req.token);
    res.json(authService.getAllUsers());
  } catch (err) {
    next(err);
  }
});

module.exports = router;
