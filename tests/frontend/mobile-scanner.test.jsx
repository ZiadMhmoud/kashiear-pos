import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import React from 'react';
import useBarcodeScanner from '../../src/hooks/useBarcodeScanner.js';
import MobileScannerModal from '../../src/components/pos/MobileScannerModal.jsx';

describe('useBarcodeScanner mobile camera bridge', () => {
  it('forwards normalized barcodes from mobile-scanner:barcode events', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner(onScan));

    window.dispatchEvent(new CustomEvent('mobile-scanner:barcode', {
      detail: { barcode: '  ٦٢٢١٠٠٠١٢٣٤٥٦ ', scanId: 'm-1', format: 'ean_13' },
    }));

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith(
      '6221000123456',
      expect.objectContaining({ source: 'mobile', scanId: 'm-1', format: 'ean_13' })
    );
  });

  it('ignores mobile scanner events when disabled', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner(onScan, { enabled: false }));

    window.dispatchEvent(new CustomEvent('mobile-scanner:barcode', {
      detail: { barcode: '99887766' },
    }));

    expect(onScan).not.toHaveBeenCalled();
  });
});

describe('MobileScannerModal', () => {
  const baseStatus = {
    isRunning: true,
    port: 4495,
    primaryIp: '192.168.1.15',
    ips: [
      { interface: 'Wi-Fi', address: '192.168.1.15', isVirtual: false, url: 'https://192.168.1.15:4495/s/token123' },
      { interface: 'Ethernet', address: '10.0.0.5', isVirtual: false, url: 'https://10.0.0.5:4495/s/token123' },
    ],
    url: 'https://192.168.1.15:4495/s/token123',
    qrDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    connectedCount: 1,
    recentScans: [{ barcode: '6221000123456', scanId: 's1', scannedAt: 1700000000000 }],
  };

  it('renders QR code, connected device count, recent scans, and handles actions', () => {
    const onClose = vi.fn();
    const onResetToken = vi.fn();
    const onOpenFirewall = vi.fn();
    const onSelectIp = vi.fn();

    render(
      <MobileScannerModal
        isOpen
        status={baseStatus}
        loading={false}
        onClose={onClose}
        onResetToken={onResetToken}
        onOpenFirewall={onOpenFirewall}
        onSelectIp={onSelectIp}
      />
    );

    expect(screen.getByText('ربط كاميرا الموبايل كسكانر باركود')).toBeInTheDocument();
    expect(screen.getByText('متصل الآن (1 موبايل)')).toBeInTheDocument();
    expect(screen.getByAltText('QR Code لربط كاميرا الموبايل')).toHaveAttribute('src', baseStatus.qrDataUrl);
    expect(screen.getByText('6221000123456')).toBeInTheDocument();

    fireEvent.click(screen.getByText('تغيير الرمز'));
    expect(onResetToken).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('فتح الجدار الناري'));
    expect(onOpenFirewall).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('إغلاق (إبقاء الاتصال نشطاً)'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
