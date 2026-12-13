'use strict';

const { safeHandle } = require('./safeHandle');
const mobileScannerServer = require('../services/mobileScannerServer.service');

function registerMobileScannerHandlers() {
  safeHandle('mobileScanner:getStatus', (_event, payload) => {
    const preferredIp = payload && typeof payload.preferredIp === 'string' ? payload.preferredIp : null;
    return mobileScannerServer.buildStatusSnapshot(preferredIp);
  });

  safeHandle('mobileScanner:start', async (_event, payload) => {
    const preferredIp = payload && typeof payload.preferredIp === 'string' ? payload.preferredIp : null;
    return mobileScannerServer.getSessionWithQr(preferredIp);
  });

  safeHandle('mobileScanner:stop', async () => {
    return mobileScannerServer.stop();
  });

  safeHandle('mobileScanner:resetToken', async (_event, payload) => {
    const preferredIp = payload && typeof payload.preferredIp === 'string' ? payload.preferredIp : null;
    return mobileScannerServer.resetSessionToken(preferredIp);
  });

  safeHandle('mobileScanner:openFirewall', async () => {
    return mobileScannerServer.openWindowsFirewallPort();
  });

  safeHandle('mobileScanner:ackScan', (_event, payload) => {
    return mobileScannerServer.ackScan(payload || {});
  });
}

module.exports = { registerMobileScannerHandlers };
