const express = require('express');
const router = express.Router();
const authService = require('../electron/services/auth.service');
const reportsService = require('../electron/services/reports.service');
const notificationsService = require('../electron/services/notifications.service');
const settingsRepo = require('../electron/repositories/settings.repository');
const resilienceService = require('../electron/services/resilience.service');
const {
  validateExpress,
  reportsQuerySchema,
  notificationsQuerySchema,
} = require('../electron/validators/zod');

router.get('/reports', validateExpress({ query: reportsQuerySchema }), (req, res, next) => {
  try {
    const period = req.query.period;
    if (!authService.getCurrentSession()) {
      return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً' });
    }
    res.json(reportsService.getFullReport(period));
  } catch (err) {
    next(err);
  }
});

router.get('/notifications', validateExpress({ query: notificationsQuerySchema }), (req, res, next) => {
  try {
    authService.requireAuth(req.token);
    res.json(notificationsService.getAll({ limit: req.query.limit }));
  } catch (err) {
    next(err);
  }
});

router.get('/settings', (req, res, next) => {
  try {
    authService.requirePermission('settings.view', req.token);
    res.json(settingsRepo.getAll());
  } catch (err) {
    next(err);
  }
});

router.get('/system/health', (req, res, next) => {
  try {
    res.json(resilienceService.getSystemBackboneHealth());
  } catch (err) {
    next(err);
  }
});

module.exports = router;
