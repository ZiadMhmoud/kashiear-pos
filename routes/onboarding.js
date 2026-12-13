const express = require('express');
const router = express.Router();
const onboardingService = require('../electron/services/onboarding.service');
const authService = require('../electron/services/auth.service');
const { validateExpress, onboardingPresetParamSchema } = require('../electron/validators/zod');

router.get('/onboarding/state', (req, res, next) => {
  try {
    res.json({ success: true, data: onboardingService.getOnboardingState() });
  } catch (err) {
    next(err);
  }
});

router.get('/onboarding/presets', (req, res, next) => {
  try {
    res.json({ success: true, data: onboardingService.getPresets() });
  } catch (err) {
    next(err);
  }
});

router.get('/onboarding/presets/:sectorKey', validateExpress({ params: onboardingPresetParamSchema }), (req, res, next) => {
  try {
    const { sectorKey } = req.params;
    res.json({ success: true, data: onboardingService.getPresetByKey(sectorKey) });
  } catch (err) {
    next(err);
  }
});

router.post('/onboarding/preview', (req, res, next) => {
  try {
    const preview = onboardingService.previewCustomizedCatalog(req.body);
    res.json({ success: true, data: preview });
  } catch (err) {
    next(err);
  }
});

router.post('/onboarding/provision', (req, res, next) => {
  try {
    authService.requireAdmin(req.token);
    const summary = onboardingService.provisionSectorData(req.body, {
      userId: req.user?.id,
      username: req.user?.username || 'admin',
    });
    res.json({ success: true, data: summary });
  } catch (err) {
    next(err);
  }
});

router.post('/onboarding/reset', (req, res, next) => {
  try {
    authService.requireAdmin(req.token);
    const result = onboardingService.resetOnboarding({
      userId: req.user?.id,
      username: req.user?.username || 'admin',
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
