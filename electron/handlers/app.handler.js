const { app } = require('electron');
const authService = require('../services/auth.service');
const { safeHandle } = require('./safeHandle');

function registerAppHandlers() {
  const authorize = (event) => authService.requireAuth(event?.sender?.id);

  safeHandle('app:restart', () => {
    app.relaunch();
    app.quit();
    return { success: true };
  }, { authorize });

  safeHandle('app:getUpdateStatus', () => require('../updater').getUpdateStatus(), { authorize });
  safeHandle('app:checkForUpdate', () => require('../updater').checkForAppUpdate(), { authorize });
  safeHandle('app:installUpdate', () => require('../updater').installDownloadedUpdate(), { authorize });
  safeHandle('app:getReleaseHistory', (_event, refresh) => (
    require('../services/releaseHistory.service').getReleaseHistory(refresh === true)
  ), { authorize });
}

module.exports = { registerAppHandlers };
