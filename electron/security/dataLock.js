// Locks the data folder (database, backups, vault key, db key) to the Windows/Unix user who runs the app,
// so other accounts on the same PC cannot copy or read shop.db or its encryption keys.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MARKER = '.owner-only';
const SENSITIVE_ITEMS = [
  { name: '.db.key', dir: false },
  { name: '.vault.key', dir: false },
  { name: 'session.key', dir: false },
  { name: 'shop.db', dir: false },
  { name: 'shop.db-wal', dir: false },
  { name: 'shop.db-shm', dir: false },
  { name: 'backups', dir: true },
  { name: 'pre-migration-backups', dir: true },
  { name: 'case-documents', dir: true },
  { name: 'crm-attachments', dir: true },
  { name: 'media', dir: true },
  { name: 'images', dir: true },
  { name: 'employee-images', dir: true },
  { name: 'ssl', dir: true },
  { name: 'open-files', dir: true },
  { name: 'logs', dir: true },
];

function currentWindowsUser() {
  if (!process.env.USERNAME) return null;
  return `${process.env.USERDOMAIN || ''}\\${process.env.USERNAME}`.replace(/^\\/, '');
}

function lockPathToOwner(targetPath, isDir) {
  if (!targetPath) return false;
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) return false;
    if (process.platform === 'win32') {
      const user = currentWindowsUser();
      if (!user) return false;
      const grant = isDir ? `${user}:(OI)(CI)F` : `${user}:F`;
      const result = spawnSync('icacls', [targetPath, '/inheritance:r', '/grant:r', grant], {
        windowsHide: true,
        timeout: 15000,
      });
      return result.status === 0;
    }
    fs.chmodSync(targetPath, isDir ? 0o700 : 0o600);
    return true;
  } catch {
    return false;
  }
}

function lockDirectoryTree(dir) {
  if (process.platform === 'win32') {
    const user = currentWindowsUser();
    if (!user) return false;
    const pending = [dir];
    let hasSymlink = false;
    while (pending.length && !hasSymlink) {
      const current = pending.pop();
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        return false;
      }
      for (const entry of entries) {
        const entryPath = path.join(current, entry.name);
        let stat;
        try {
          stat = fs.lstatSync(entryPath);
        } catch {
          return false;
        }
        if (stat.isSymbolicLink()) {
          hasSymlink = true;
          break;
        }
        if (stat.isDirectory()) pending.push(entryPath);
      }
    }
    if (!hasSymlink) {
      const result = spawnSync(
        'icacls',
        [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`, '/T', '/C'],
        { windowsHide: true, timeout: 60000 }
      );
      return result.status === 0;
    }
  }

  let allOk = true;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    let stat;
    try {
      stat = fs.lstatSync(entryPath);
    } catch {
      allOk = false;
      continue;
    }
    if (stat.isSymbolicLink()) {
      allOk = false;
      continue;
    }
    const isDir = stat.isDirectory();
    if (!lockPathToOwner(entryPath, isDir)) allOk = false;
    if (isDir && !lockDirectoryTree(entryPath)) allOk = false;
  }
  return allOk;
}

function lockToOwner(dir) {
  if (!dir || dir === ':memory:') return false;
  const marker = path.join(dir, MARKER);
  try {
    if (fs.existsSync(marker)) return true;
    if (!lockPathToOwner(dir, true)) return false;
    fs.writeFileSync(marker, 'ok');
    return true;
  } catch {
    // Best effort: a locked-down or read-only folder must never stop the app from starting.
    return false;
  }
}

function lockSensitiveFiles(dir) {
  if (!dir || dir === ':memory:' || !fs.existsSync(dir)) return false;
  let allOk = true;
  for (const item of SENSITIVE_ITEMS) {
    const target = path.join(dir, item.name);
    if (!fs.existsSync(target)) continue;
    if (!lockPathToOwner(target, item.dir)) {
      allOk = false;
      continue;
    }
    if (item.dir && !lockDirectoryTree(target)) allOk = false;
  }
  return allOk;
}

function getWindowsPrivilegeInfo() {
  if (process.platform !== 'win32') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    return { isAdminAccount: uid === 0, isElevated: uid === 0 };
  }
  try {
    const out = spawnSync('whoami', ['/groups'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).stdout || '';
    const adminLine = out.split(/\r?\n/).find((line) => line.includes('S-1-5-32-544'));
    if (!adminLine) return { isAdminAccount: false, isElevated: false };
    const isElevated = !/deny only/i.test(adminLine);
    return { isAdminAccount: true, isElevated };
  } catch {
    return { isAdminAccount: null, isElevated: null };
  }
}

function getWindowsLockdownStatus(dir) {
  const priv = getWindowsPrivilegeInfo();
  const markerExists = Boolean(dir && dir !== ':memory:' && fs.existsSync(path.join(dir, MARKER)));
  return {
    platform: process.platform,
    dirLocked: markerExists,
    isAdminAccount: priv.isAdminAccount,
    isElevated: priv.isElevated,
    cashierIsolationRecommended: process.platform === 'win32' && priv.isAdminAccount === true,
  };
}

module.exports = {
  lockToOwner,
  lockPathToOwner,
  lockSensitiveFiles,
  getWindowsPrivilegeInfo,
  getWindowsLockdownStatus,
  MARKER,
};
