const { dialog, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const SettingsService = require('../services/settings.service');
const { getDefaultBackupPath } = require('../services/backup.service');
const authService = require('../services/auth.service');
const { safeHandle } = require('./safeHandle');
const pickedFiles = require('../security/pickedFiles');
const legalBackup = require('../services/legalBackup.service');

// Loaded on first use: its migration helpers open the database connection as soon as they load.
const cloudSync = () => require('../services/cloudSync.service');
const cloudCustomerSync = () => require('../services/cloudCustomerSync.service');

// A backup sealed by another PC's key answers "needs a recovery key"; the screen asks and calls again with it.
async function restoreWithKey(file, recoveryKey) {
  try {
    const res = await SettingsService.restoreDatabase(file, { recoveryKey });
    return { success: true, message: res.message };
  } catch (error) {
    if (error.code !== 'RECOVERY_KEY_REQUIRED') throw error;
    pickedFiles.remember(file);
    return { success: false, needsRecoveryKey: true, sourceFile: file, message: error.message };
  }
}

function registerSettingsHandlers() {
  safeHandle('settings:getCloudCustomerSyncDisclosure', () => {
    authService.requireAdmin();
    return cloudCustomerSync().getDisclosureStatus();
  });

  safeHandle('settings:acceptCloudCustomerSyncDisclosure', () => {
    authService.requireAdmin();
    return cloudCustomerSync().acceptDisclosure(authService.getCurrentSession()?.id);
  });

  safeHandle('settings:revokeCloudCustomerSyncDisclosure', () => {
    authService.requireAdmin();
    return cloudCustomerSync().revokeDisclosure(authService.getCurrentSession()?.id);
  });

  safeHandle('settings:getAll', () => {
    authService.requireAuth();
    return SettingsService.getSettings();
  });

  // Desktop -> erp-api upload (see services/cloudSync.service.js)
  safeHandle('cloudSync:getStatus', () => {
    authService.requireAdmin();
    return cloudSync().getStatus();
  });

  safeHandle('cloudSync:configure', (_event, config) => {
    authService.requireAdmin();
    return cloudSync().configure(config);
  });

  // Optional public-key pinning of the sync server (see security/spkiPin.js).
  safeHandle('cloudSync:inspectCertificate', async () => {
    authService.requireAdmin();
    return cloudSync().inspectCertificate();
  });

  safeHandle('cloudSync:setPin', async (_event, enabled) => {
    authService.requireAdmin();
    return cloudSync().setPin(enabled === true);
  });

  // Replacement device: pull the lost device's data back (refuses unless this database is empty).
  safeHandle('cloudSync:restore', async () => {
    authService.requireAdmin();
    return require('../services/cloudRestore.service').restoreFromCloud();
  });

  safeHandle('cloudSync:syncNow', async () => {
    authService.requireAdmin();
    await cloudSync().syncOnce();
    return cloudSync().getStatus();
  });

  safeHandle('settings:save', (_event, settingsData) => {
    authService.requireAdmin();
    return SettingsService.saveSettings(settingsData);
  });

  safeHandle('settings:backup', async (event) => {
    authService.requireAdmin();
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(win, {
      title: 'حفظ نسخة احتياطية من قاعدة البيانات',
      // The user's own Documents folder; a drive root like D:\ is writable by every Windows account.
      defaultPath: getDefaultBackupPath(),
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite'] }]
    });

    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }

    const res = await SettingsService.backupDatabase(result.filePath);
    return res;
  });

  safeHandle('settings:restore', async (event, options) => {
    authService.requireAdmin();
    // Second call after "needs a recovery key": the file picked a moment ago, plus the key the owner typed.
    const again = typeof options?.sourceFile === 'string' && pickedFiles.consume(options.sourceFile) ? options.sourceFile : null;
    if (again) return restoreWithKey(again, options.recoveryKey);
    const win = BrowserWindow.fromWebContents(event.sender);
    const openOptions = {
      title: 'اختر ملف النسخة الاحتياطية لاستعادتها',
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite', 'bak'] }],
      defaultPath: path.dirname(getDefaultBackupPath()),
    };

    const result = await dialog.showOpenDialog(win, openOptions);

    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { canceled: true };
    }

    return restoreWithKey(result.filePaths[0], undefined);
  });

  safeHandle('settings:getLegalKeyStatus', () => {
    authService.requireAdmin();
    return legalBackup.getStatus();
  });

  // The recovery key opens every case document and sealed field, so the owner re-types their password first.
  safeHandle('settings:exportLegalRecoveryKey', async (event, password) => {
    authService.requireAdmin();
    authService.verifyPassword(password, event?.sender?.id ?? 'default');
    try {
      require('../services/audit.service').logAction({ actionType: 'legal_key_export', title: 'عرض مفتاح استرداد ملفات المكتب', severity: 'warning' });
    } catch {
      // The audit table is not available: the owner still gets the key.
    }
    return { recoveryKey: await legalBackup.exportRecoveryKey() };
  });

  safeHandle('settings:uploadLogo', async (event) => {
    authService.requireAdmin();
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: 'اختر صورة شعار المحل (Logo)',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }]
    });

    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { canceled: true };
    }

    const imagePath = result.filePaths[0];
    const ext = path.extname(imagePath).toLowerCase().replace('.', '') || 'png';
    const fileData = fs.readFileSync(imagePath);
    const base64Data = `data:image/${ext === 'svg' ? 'svg+xml' : ext};base64,${fileData.toString('base64')}`;

    // حفظ الشعار فوراً في الإعدادات
    SettingsService.saveSettings({ store_logo: base64Data });

    return { success: true, dataUrl: base64Data };
  });
}

module.exports = { registerSettingsHandlers };
