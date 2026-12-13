const { app } = require('electron');

if (app.isPackaged) {
  const blockedFlag = (arg) => /^--(inspect|inspect-brk|inspect-port|remote-debugging-port|remote-debugging-pipe)(=|$)/i.test(String(arg));
  if (process.env.ELECTRON_RUN_AS_NODE || process.execArgv.some(blockedFlag) || process.argv.some(blockedFlag)) {
    try {
      require('./electron-obfuscated/security/securityAudit').recordSecurityEvent({
        event: 'db_debug_blocked',
        title: 'تم منع محاولة تشغيل البرنامج بوضع الفحص أو التصحيح',
        severity: 'critical',
        details: { runAsNode: Boolean(process.env.ELECTRON_RUN_AS_NODE), argv: process.argv.slice(1) },
      });
    } catch {}
    app.exit(1);
    process.exit(1);
  }
}

require(app.isPackaged ? './electron-obfuscated/main.js' : './electron/main.js');
