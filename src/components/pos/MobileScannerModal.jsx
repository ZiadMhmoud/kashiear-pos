import { useEffect, useState } from 'react';
import { CameraIcon, CheckIcon, CloseIcon, RefreshIcon, ShieldIcon } from '../icons/PosIcons.jsx';
import '../../styles/mobileScannerModal.css';

export default function MobileScannerModal({
  isOpen,
  onClose,
  status,
  loading,
  error,
  notice,
  onSelectIp,
  onResetToken,
  onStopServer,
  onOpenFirewall,
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const connectedCount = status?.connectedCount || 0;
  const isRunning = Boolean(status?.isRunning);
  const ips = status?.ips || [];
  const recentScans = status?.recentScans || [];

  async function handleCopyUrl() {
    if (!status?.url) return;
    try {
      await navigator.clipboard.writeText(status.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  }

  return (
    <div className="mscan-backdrop" role="presentation" onClick={onClose}>
      <div
        className="mscan-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mscan-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="mscan-header">
          <div className="mscan-title-wrap">
            <span className="mscan-icon-box" aria-hidden="true">
              <CameraIcon size={22} />
            </span>
            <div>
              <h2 id="mscan-modal-title" className="mscan-title">ربط كاميرا الموبايل كسكانر باركود</h2>
              <p className="mscan-subtitle">امسح المنتجات بكاميرا هاتفك مباشرة بدون جهاز سكانر خارجي</p>
            </div>
          </div>
          <button type="button" className="mscan-close-btn" onClick={onClose} aria-label="إغلاق">
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="mscan-status-bar" role="status" aria-live="polite">
          <span className={`mscan-status-pill ${connectedCount > 0 ? 'is-connected' : isRunning ? 'is-waiting' : ''}`}>
            <span className="mscan-dot" aria-hidden="true" />
            {connectedCount > 0
              ? `متصل الآن (${connectedCount} ${connectedCount === 1 ? 'موبايل' : 'أجهزة'})`
              : isRunning
                ? 'جاهز — في انتظار مسح رمز QR من الموبايل...'
                : 'جارٍ تشغيل خدمة كاميرا الموبايل...'}
          </span>
          {status?.port && (
            <span style={{ fontSize: '12px', color: '#64748b', direction: 'ltr' }}>
              HTTPS Port: {status.port}
            </span>
          )}
        </div>

        {error && (
          <div className="mscan-notice is-error" role="alert">
            {error}
          </div>
        )}
        {notice && !error && (
          <div className="mscan-notice" role="status">
            {notice}
          </div>
        )}

        <div className="mscan-body">
          <div className="mscan-qr-card">
            {status?.qrDataUrl ? (
              <img
                className="mscan-qr-img"
                src={status.qrDataUrl}
                alt="QR Code لربط كاميرا الموبايل"
              />
            ) : (
              <div className="mscan-qr-placeholder">
                {loading ? 'جارٍ توليد رمز الربط...' : 'تعذر توليد رمز QR'}
              </div>
            )}
            <span style={{ fontSize: '12px', color: '#64748b', textAlign: 'center' }}>
              امسح الكود بكاميرا الموبايل لفتح صفحة السكانر
            </span>
          </div>

          <div className="mscan-steps">
            <ol className="mscan-step-list">
              <li>تأكد أن الموبايل والكمبيوتر متصلان على <strong>نفس شبكة الواي فاي (Wi-Fi)</strong>.</li>
              <li>امسح رمز QR بكاميرا الموبايل أو افتح الرابط أدناه في متصفح الهاتف.</li>
              <li>وجّه كاميرا الموبايل نحو باركود أي منتج ليُضاف فوراً إلى الفاتورة أو حقل الباركود.</li>
            </ol>

            {ips.length > 1 && (
              <label className="mscan-field">
                <span className="mscan-label">عنوان الشبكة (اختر شبكة الواي فاي إذا كان لديك أكثر من محول)</span>
                <select
                  className="mscan-select"
                  value={status?.primaryIp || ''}
                  onChange={(e) => onSelectIp?.(e.target.value)}
                  disabled={loading}
                >
                  {ips.map((entry) => (
                    <option key={entry.address} value={entry.address}>
                      {entry.address} ({entry.interface}{entry.isVirtual ? ' - افتراضي' : ''})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="mscan-field">
              <span className="mscan-label">رابط كاميرا الموبايل المباشر</span>
              <div className="mscan-url-row">
                <input
                  type="text"
                  readOnly
                  className="mscan-url-input"
                  value={status?.url || ''}
                  onClick={(e) => e.target.select()}
                  aria-label="رابط كاميرا الموبايل"
                />
                <button type="button" className="mscan-btn" onClick={handleCopyUrl} disabled={!status?.url}>
                  {copied ? <><CheckIcon size={15} /> تم النسخ</> : 'نسخ'}
                </button>
              </div>
            </div>

            <div className="mscan-hint-box">
              <strong>ملاحظة للمرة الأولى:</strong> لأن الاتصال محلي مشفر (HTTPS)، إذا ظهرت على الموبايل رسالة أمان اضغط{' '}
              <strong>خيارات متقدمة (Advanced) ← المتابعة إلى الموقع</strong> ثم اسمح بإذن الكاميرا.
            </div>
          </div>
        </div>

        {recentScans.length > 0 && (
          <div className="mscan-recent-box">
            <div className="mscan-recent-title">آخر الأكواد المستلمة من الموبايل:</div>
            <div className="mscan-recent-list">
              {recentScans.slice(0, 6).map((item) => (
                <span key={item.scanId || `${item.barcode}-${item.scannedAt}`} className="mscan-scan-chip">
                  {item.barcode}
                </span>
              ))}
            </div>
          </div>
        )}

        <footer className="mscan-footer">
          <div className="mscan-footer-group">
            <button
              type="button"
              className="mscan-btn"
              onClick={onOpenFirewall}
              disabled={loading}
              title="السماح للاتصال من الموبايل عبر جدار حماية Windows"
            >
              <ShieldIcon size={15} />
              <span>فتح الجدار الناري</span>
            </button>
            <button
              type="button"
              className="mscan-btn"
              onClick={onResetToken}
              disabled={loading}
              title="فصل الأجهزة المتصلة وإنشاء رمز QR جديد"
            >
              <RefreshIcon size={15} />
              <span>تغيير الرمز</span>
            </button>
            {isRunning && (
              <button
                type="button"
                className="mscan-btn is-danger"
                onClick={onStopServer}
                disabled={loading}
              >
                إيقاف
              </button>
            )}
          </div>

          <button type="button" className="mscan-btn is-primary" onClick={onClose}>
            إغلاق (إبقاء الاتصال نشطاً)
          </button>
        </footer>
      </div>
    </div>
  );
}
