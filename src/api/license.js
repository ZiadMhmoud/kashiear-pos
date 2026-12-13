// GENERATED from electron/preload.js by scripts/generate-renderer-api.js. Do not edit by hand.
// License & Software Activation
import { bridgeMethod } from './bridge.js';

export const getLicenseStatus = bridgeMethod('getLicenseStatus');
export const activateSoftware = bridgeMethod('activateSoftware');
export const getCertificate = bridgeMethod('getCertificate');
export const syncCertificate = bridgeMethod('syncCertificate');
export const getConnectionState = bridgeMethod('getConnectionState');
export const getLicenseAgreement = bridgeMethod('getLicenseAgreement');
export const exportAllData = bridgeMethod('exportAllData');
export const previewLockedData = bridgeMethod('previewLockedData');
export const exportLockedTable = bridgeMethod('exportLockedTable');
export const releaseDataPreview = bridgeMethod('releaseDataPreview');
export const onLicenseStatusChanged = bridgeMethod('onLicenseStatusChanged');
export const onLicenseVerificationFailed = bridgeMethod('onLicenseVerificationFailed');
