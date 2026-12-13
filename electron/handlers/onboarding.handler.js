const onboardingService = require('../services/onboarding.service');
const { logError } = require('../services/logger.service');
const authService = require('../services/auth.service');
const { safeHandle } = require('./safeHandle');

/**
 * حارس القنوات المعدِّلة لمعالج الإعداد:
 * - مع جلسة مسجلة: يشترط صلاحية المدير
 * - بدون جلسة: مسموح فقط قبل إنشاء أي مستخدم (أول تشغيل)، وليس لمجرد أن
 *   المعالج لم يكتمل؛ فقد يعمل متجر لم يُكمل المعالج قط
 */
function requireOnboardingMutationAllowed() {
  const session = authService.getCurrentSession();
  if (session) {
    authService.requireAdmin();
    return;
  }

  if (!authService.isInitialAdminSetupOpen()) {
    throw new Error('غير مصرح لك: سجّل الدخول كمدير لتعديل إعداد النظام');
  }
}

// The wizard runs before any account exists, so safeHandle's default per-channel permission
// check (it demands a login) would lock a new shop out of its own setup. Reads stay open as
// they always were; changes go through the guard above.
const openRead = { authorize: () => {} };
const guardedWrite = { authorize: requireOnboardingMutationAllowed };

function registerOnboardingHandlers() {
  safeHandle('onboarding:getState', async () => {
    return { success: true, data: onboardingService.getOnboardingState() };
  }, openRead);

  safeHandle('onboarding:getPresets', async () => {
    return { success: true, data: onboardingService.getPresets() };
  }, openRead);

  safeHandle('onboarding:getPreset', async (_event, sectorKey) => {
    return { success: true, data: onboardingService.getPresetByKey(sectorKey) };
  }, openRead);

  safeHandle('onboarding:activatePreset', async (_event, payload) => {
    return { success: true, data: onboardingService.activatePreset(payload || {}) };
  }, guardedWrite);

  safeHandle('onboarding:updateState', async (_event, stateData) => {
    return { success: true, data: onboardingService.updateOnboardingState(stateData) };
  }, guardedWrite);

  safeHandle('onboarding:preview', async (_event, previewData) => {
    return { success: true, data: onboardingService.previewCustomizedCatalog(previewData) };
  }, openRead);

  safeHandle('onboarding:provision', async (_event, payload) => {
    const session = authService.getCurrentSession();
    const summary = onboardingService.provisionSectorData(payload, {
      userId: session?.id ?? null,
      username: session?.username,
    });
    return { success: true, data: summary };
  }, guardedWrite);

  safeHandle('onboarding:reset', async () => {
    return { success: true, data: onboardingService.resetOnboarding() };
  }, guardedWrite);
}

module.exports = {
  registerOnboardingHandlers,
};
