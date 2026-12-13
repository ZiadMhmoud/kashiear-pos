// GENERATED from electron/preload.js by scripts/generate-renderer-api.js. Do not edit by hand.
// App lifecycle
import { bridgeMethod } from './bridge.js';

export const restartApp = bridgeMethod('restartApp');
export const getAppUpdateStatus = bridgeMethod('getAppUpdateStatus');
export const checkForAppUpdate = bridgeMethod('checkForAppUpdate');
export const installAppUpdate = bridgeMethod('installAppUpdate');
export const getAppReleaseHistory = bridgeMethod('getAppReleaseHistory');
export const onAppUpdateStatus = bridgeMethod('onAppUpdateStatus');
export const relaunchAfterError = bridgeMethod('relaunchAfterError');
