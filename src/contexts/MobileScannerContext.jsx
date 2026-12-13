import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import * as mobileScannerApi from '../api/mobileScanner.js';
import MobileScannerModal from '../components/pos/MobileScannerModal.jsx';

const MobileScannerContext = createContext({
  status: { isRunning: false, connectedCount: 0, recentScans: [] },
  connectedCount: 0,
  isRunning: false,
  openMobileScanner: () => {},
  closeMobileScanner: () => {},
});

export function MobileScannerProvider({ children, enabled = true }) {
  const [status, setStatus] = useState({ isRunning: false, connectedCount: 0, recentScans: [] });
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;

    if (mobileScannerApi.getMobileScannerStatus.isAvailable()) {
      mobileScannerApi.getMobileScannerStatus()
        .then((next) => {
          if (next) setStatus(next);
        })
        .catch(() => {});
    }

    const unsubScan = mobileScannerApi.onMobileBarcodeScanned.ifAvailable((scan) => {
      if (!scan || !scan.barcode) return;
      setStatus((prev) => ({
        ...prev,
        recentScans: [scan, ...(prev.recentScans || [])].slice(0, 15),
      }));
      try {
        window.dispatchEvent(new CustomEvent('mobile-scanner:barcode', { detail: scan }));
      } catch {
        // Ignore dispatch failure
      }
    }) || (() => {});

    const unsubStatus = mobileScannerApi.onMobileScannerStatusChanged.ifAvailable((next) => {
      if (!next) return;
      setStatus((prev) => ({
        ...prev,
        ...next,
        qrDataUrl: next.qrDataUrl !== undefined ? next.qrDataUrl : prev.qrDataUrl,
      }));
    }) || (() => {});

    return () => {
      unsubScan();
      unsubStatus();
    };
  }, [enabled]);

  const startOrRefresh = useCallback(async (preferredIp = null) => {
    if (!mobileScannerApi.startMobileScanner.isAvailable()) {
      setError('خدمة كاميرا الموبايل غير متاحة في هذه الجلسة');
      return null;
    }
    setLoading(true);
    setError('');
    try {
      const next = await mobileScannerApi.startMobileScanner(preferredIp);
      if (next) setStatus(next);
      return next;
    } catch (err) {
      setError(err?.message || 'تعذر تشغيل خادم كاميرا الموبايل');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const openMobileScanner = useCallback(() => {
    setNotice('');
    setIsModalOpen(true);
    startOrRefresh();
  }, [startOrRefresh]);

  const closeMobileScanner = useCallback(() => {
    setIsModalOpen(false);
  }, []);

  const handleSelectIp = useCallback((ip) => {
    setNotice('');
    startOrRefresh(ip);
  }, [startOrRefresh]);

  const handleResetToken = useCallback(async () => {
    if (!mobileScannerApi.resetMobileScannerToken.isAvailable()) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const next = await mobileScannerApi.resetMobileScannerToken(status?.primaryIp || null);
      if (next) setStatus(next);
      setNotice('تم إنشاء رمز QR جديد وفصل الأجهزة السابقة.');
    } catch (err) {
      setError(err?.message || 'تعذر تغيير رمز الربط');
    } finally {
      setLoading(false);
    }
  }, [status]);

  const handleStopServer = useCallback(async () => {
    if (!mobileScannerApi.stopMobileScanner.isAvailable()) return;
    setLoading(true);
    setError('');
    try {
      await mobileScannerApi.stopMobileScanner();
      setStatus({ isRunning: false, connectedCount: 0, recentScans: [] });
      setNotice('تم إيقاف خدمة كاميرا الموبايل.');
    } catch (err) {
      setError(err?.message || 'تعذر إيقاف الخدمة');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleOpenFirewall = useCallback(async () => {
    if (!mobileScannerApi.openMobileScannerFirewall.isAvailable()) return;
    setLoading(true);
    setError('');
    try {
      const res = await mobileScannerApi.openMobileScannerFirewall();
      if (res?.success) {
        setNotice(res.message || 'تم فتح المنفذ في جدار الحماية بنجاح.');
      } else {
        setError(res?.message || 'تعذر فتح المنفذ في جدار الحماية');
      }
    } catch (err) {
      setError(err?.message || 'تعذر فتح المنفذ في جدار الحماية');
    } finally {
      setLoading(false);
    }
  }, []);

  return (
    <MobileScannerContext.Provider
      value={{
        status,
        connectedCount: status?.connectedCount || 0,
        isRunning: Boolean(status?.isRunning),
        openMobileScanner,
        closeMobileScanner,
      }}
    >
      {children}
      <MobileScannerModal
        isOpen={isModalOpen}
        onClose={closeMobileScanner}
        status={status}
        loading={loading}
        error={error}
        notice={notice}
        onSelectIp={handleSelectIp}
        onResetToken={handleResetToken}
        onStopServer={handleStopServer}
        onOpenFirewall={handleOpenFirewall}
      />
    </MobileScannerContext.Provider>
  );
}

export function useMobileScanner() {
  return useContext(MobileScannerContext);
}
