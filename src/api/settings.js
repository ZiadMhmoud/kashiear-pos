// GENERATED from electron/preload.js by scripts/generate-renderer-api.js. Do not edit by hand.
// Backups; Store Settings & System Customization & Backup
import { bridgeMethod } from './bridge.js';

export const backupNow = bridgeMethod('backupNow');
export const restoreBackup = bridgeMethod('restoreBackup');
export const getExternalBackupStatus = bridgeMethod('getExternalBackupStatus');
export const chooseExternalBackupFolder = bridgeMethod('chooseExternalBackupFolder');
export const clearExternalBackupFolder = bridgeMethod('clearExternalBackupFolder');
export const getSettings = bridgeMethod('getSettings');
export const saveSettings = bridgeMethod('saveSettings');
export const backupDatabase = bridgeMethod('backupDatabase');
export const restoreDatabase = bridgeMethod('restoreDatabase');
export const getLegalKeyStatus = bridgeMethod('getLegalKeyStatus');
export const exportLegalRecoveryKey = bridgeMethod('exportLegalRecoveryKey');
export const uploadStoreLogo = bridgeMethod('uploadStoreLogo');
export const getCloudSyncStatus = bridgeMethod('getCloudSyncStatus');
export const configureCloudSync = bridgeMethod('configureCloudSync');
export const syncCloudNow = bridgeMethod('syncCloudNow');
export const restoreCloudData = bridgeMethod('restoreCloudData');
export const inspectCloudCertificate = bridgeMethod('inspectCloudCertificate');
export const setCloudSyncPin = bridgeMethod('setCloudSyncPin');
export const getCloudCustomerSyncDisclosure = bridgeMethod('getCloudCustomerSyncDisclosure');
export const acceptCloudCustomerSyncDisclosure = bridgeMethod('acceptCloudCustomerSyncDisclosure');
export const revokeCloudCustomerSyncDisclosure = bridgeMethod('revokeCloudCustomerSyncDisclosure');
