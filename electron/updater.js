const { app, dialog, BrowserWindow } = require('electron');
const { autoUpdater } = require('electron-updater');
const log = require('electron-log');

log.transports.file.level = 'info';
autoUpdater.logger = log;
autoUpdater.autoDownload = true;
// لو العميل اختار "لاحقًا" التحديث يتثبت لوحده أول ما يقفل البرنامج.
autoUpdater.autoInstallOnAppQuit = true;

const CHECK_EVERY_MS = 15 * 60 * 1000;
const UPDATE_STATUS_CHANNEL = 'app:update-status';
let promptOpen = false;
let checkPromise = null;
let configured = false;
let updateState = {
  state: 'idle',
  availableVersion: null,
  percent: 0,
  error: null,
};

function supportsAutomaticUpdates({
  isPackaged = app.isPackaged,
  platform = process.platform,
  appImage = process.env.APPIMAGE,
} = {}) {
  if (!isPackaged) return false;
  if (platform === 'win32' || platform === 'darwin') return true;
  return platform === 'linux' && Boolean(appImage);
}

// electron-updater errors embed the raw HTTP headers and URLs; log them, show only a short Arabic message.
function describeUpdateError(error, fallback) {
  const text = String(error?.message || '');
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|net::ERR_/i.test(text)) return 'لا يوجد اتصال بالإنترنت، حاول لاحقًا.';
  if (/\b404\b|Cannot find (latest|channel)|No published versions/i.test(text)) return 'ملف التحديث غير منشور على الخادم بعد.';
  if (/\b(403|429)\b|rate limit/i.test(text)) return 'تم تجاوز حد الطلبات من GitHub. حاول بعد قليل.';
  if (/sha512|checksum|signature|not signed/i.test(text)) return 'فشل التحقق من سلامة ملف التحديث، لم يتم تثبيته.';
  return fallback;
}

function getUpdateStatus() {
  return {
    ...updateState,
    currentVersion: app.getVersion(),
    platform: process.platform,
    supported: supportsAutomaticUpdates(),
  };
}

function publishUpdateStatus(patch) {
  updateState = { ...updateState, ...patch };
  const status = getUpdateStatus();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(UPDATE_STATUS_CHANNEL, status);
  }
}

function check() {
  if (!supportsAutomaticUpdates()) return Promise.resolve(getUpdateStatus());
  if (checkPromise) return checkPromise;
  if (['downloading', 'downloaded'].includes(updateState.state)) {
    return Promise.resolve(getUpdateStatus());
  }

  publishUpdateStatus({ state: 'checking', error: null });
  checkPromise = autoUpdater.checkForUpdates()
    .then((result) => {
      if (updateState.state === 'checking') {
        publishUpdateStatus({
          state: result?.isUpdateAvailable ? 'downloading' : 'up-to-date',
          availableVersion: result?.updateInfo?.version || null,
        });
      }
      return getUpdateStatus();
    })
    .catch((error) => {
      log.error('Automatic update check failed:', error);
      publishUpdateStatus({ state: 'error', error: describeUpdateError(error, 'تعذر التحقق من التحديثات') });
      return getUpdateStatus();
    })
    .finally(() => {
      checkPromise = null;
    });
  return checkPromise;
}

async function askToRestart() {
  if (promptOpen) return;
  promptOpen = true;
  try {
    const parent = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    const options = {
      type: 'question',
      buttons: ['إعادة التشغيل الآن', 'لاحقًا'],
      defaultId: 0,
      cancelId: 1,
      message: 'تم تنزيل تحديث جديد. هل تريد إعادة تشغيل التطبيق الآن؟',
      detail: 'لو اخترت "لاحقًا" هيتثبت التحديث تلقائيًا عند إغلاق البرنامج.',
    };
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    if (response === 0) autoUpdater.quitAndInstall();
  } finally {
    promptOpen = false;
  }
}

function configureUpdater() {
  if (configured || !supportsAutomaticUpdates()) return;
  configured = true;

  // The update source is fixed at build time; renderer or environment input cannot redirect it.

  autoUpdater.on('checking-for-update', () => {
    log.info('Checking for updates.');
    publishUpdateStatus({ state: 'checking', error: null });
  });
  autoUpdater.on('update-available', (info) => {
    log.info('Update available:', info.version);
    publishUpdateStatus({ state: 'downloading', availableVersion: info.version, percent: 0, error: null });
  });
  autoUpdater.on('update-not-available', () => {
    log.info('No update available.');
    publishUpdateStatus({ state: 'up-to-date', availableVersion: null, percent: 0, error: null });
  });
  autoUpdater.on('download-progress', (progress) => {
    const rawPercent = Number(progress?.percent);
    const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, Math.round(rawPercent))) : 0;
    publishUpdateStatus({ state: 'downloading', percent });
  });
  autoUpdater.on('error', (error) => {
    log.error('Automatic update failed:', error);
    publishUpdateStatus({ state: 'error', error: describeUpdateError(error, 'فشل تنزيل التحديث') });
  });
  autoUpdater.on('update-downloaded', (info) => {
    publishUpdateStatus({
      state: 'downloaded',
      availableVersion: info?.version || updateState.availableVersion,
      percent: 100,
      error: null,
    });
    askToRestart().catch((error) => log.error('Could not display the update restart prompt:', error));
  });

  check();
  const timer = setInterval(check, CHECK_EVERY_MS);
  timer.unref();
}

// The server refused this app version: show it in the status and check for the update right away.
function markUpdateRequired(message) {
  publishUpdateStatus({ required: true, error: message || null });
  return check();
}

function installDownloadedUpdate() {
  if (updateState.state !== 'downloaded') {
    throw new Error('لا يوجد تحديث مكتمل للتثبيت الآن');
  }
  autoUpdater.quitAndInstall();
  return { success: true };
}

module.exports = {
  configureUpdater,
  getUpdateStatus,
  checkForAppUpdate: check,
  markUpdateRequired,
  installDownloadedUpdate,
  supportsAutomaticUpdates,
  describeUpdateError,
};
