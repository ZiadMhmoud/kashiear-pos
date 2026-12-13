const { logWarn } = require('../services/logger.service');
const authService = require('../services/auth.service');
const { safeHandle } = require('./safeHandle');
const {
  loginSchema,
  createAdminSchema,
  updateProfileSchema,
  personalProfileSchema,
  resetWithKeySchema,
  resetWithChallengeSchema,
  changePasswordSchema,
} = require('../validators/schema');

function registerAuthHandlers() {
  safeHandle('auth:isSetupRequired', () => authService.isSetupRequired());
  safeHandle('auth:getSetupStatus', () => authService.getSetupStatus());

  safeHandle('auth:createInitialAdmin', createAdminSchema, (event, credentials) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.createInitialAdmin(credentials, callerId);
  });

  safeHandle('auth:login', loginSchema, (event, credentials) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.login(credentials.username, credentials.password, callerId);
  });

  safeHandle('auth:verifyPassword', (event, password) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.verifyPassword(password, callerId);
  });

  safeHandle('auth:logout', (event) => {
    const callerId = event?.sender?.id ?? 'default';
    authService.logout(callerId);
    return true;
  });

  safeHandle('auth:getSession', (event) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.getCurrentSession(callerId);
  });

  safeHandle('auth:refreshSession', (event) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.refreshSession(callerId);
  });

  safeHandle('auth:updateProfile', updateProfileSchema, (event, data) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.updateProfile(data, callerId);
  });

  safeHandle('auth:getMyProfile', (event) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.getMyProfile(callerId);
  });

  safeHandle('auth:saveMyProfile', personalProfileSchema, (event, profile) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.saveMyProfile(profile, callerId);
  });

  safeHandle('auth:changePassword', changePasswordSchema, (event, newPassword) => {
    const callerId = event?.sender?.id ?? 'default';
    return authService.changePassword(newPassword, callerId);
  });

  safeHandle('auth:getRecoveryChallenge', () => {
    return authService.getRecoveryChallenge();
  });

  safeHandle('auth:resetWithRecoveryKey', resetWithKeySchema, (event, data) => {
    return authService.resetAdminPasswordWithRecoveryKey(data);
  });

  safeHandle('auth:resetWithChallenge', resetWithChallengeSchema, (event, data) => {
    return authService.resetAdminPasswordWithChallenge(data);
  });

  safeHandle('auth:reportSecurityBreach', (event, data) => {
    const callerId = event?.sender?.id ?? 'default';
    const session = authService.getCurrentSession(callerId);

    // 1. Rollback any open database transaction immediately
    let rolledBack = false;
    try {
      const { db } = require('../database/db');
      if (db && db.inTransaction) {
        db.prepare('ROLLBACK').run();
        rolledBack = true;
      }
    } catch (err) {
      logWarn('[Security/Rollback] Rollback on breach report:', err.message);
    }

    // 2. Invalidate and revoke the JWT token immediately
    try {
      authService.logout(callerId);
    } catch (err) {
      logWarn('[Security/Logout] Logout on breach report:', err.message);
    }

    // 3. Log security breach in audit
    try {
      require('../services/audit.service').logAction({
        actionType: 'security_violation',
        title: 'محاولة عبث / وصول غير مصرح بشاشة إدارية',
        details: `المستخدم (${session?.username || data?.user || 'مجهول'}) حاول الدخول إلى شاشة (${data?.page || 'غير محددة'}) بدون صلاحية. تم إنهاء الجلسة وحذف الـ JWT وتطبيق Rollback.`,
        userId: session?.id,
        username: session?.username || data?.user,
        severity: 'critical'
      });
    } catch {}

    return { success: true, rolledBack, jwtRevoked: true };
  });
}

module.exports = { registerAuthHandlers };
