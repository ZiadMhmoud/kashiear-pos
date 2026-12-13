// GENERATED from electron/preload.js by scripts/generate-renderer-api.js. Do not edit by hand.
// Mobile Camera Scanner Bridge
import { bridgeMethod } from './bridge.js';

export const getMobileScannerStatus = bridgeMethod('getMobileScannerStatus');
export const startMobileScanner = bridgeMethod('startMobileScanner');
export const stopMobileScanner = bridgeMethod('stopMobileScanner');
export const resetMobileScannerToken = bridgeMethod('resetMobileScannerToken');
export const openMobileScannerFirewall = bridgeMethod('openMobileScannerFirewall');
export const ackMobileScannerScan = bridgeMethod('ackMobileScannerScan');
export const onMobileBarcodeScanned = bridgeMethod('onMobileBarcodeScanned');
export const onMobileScannerStatusChanged = bridgeMethod('onMobileScannerStatusChanged');
