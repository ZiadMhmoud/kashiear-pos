import { useState } from 'react';
import { normalizeErrorMessage } from '../utils/normalizeError';
import * as licenseApi from '../api/license.js';
import eula from '../../shared/eula.json';
import LegalDocumentText, { fillPlaceholders } from './LegalDocumentText.jsx';
import LicenseDataBrowser from './LicenseDataBrowser.jsx';

const EULA_VALUES = {
  product_name: eula.productName,
  vendor_name: eula.vendor.name,
  vendor_phone: eula.vendor.phone,
  vendor_email: eula.vendor.email,
  vendor_address: eula.vendor.address,
};

// The owner can always browse and take the shop's data out while the app is locked.
function ExportDataSection({ onOpenDataBrowser }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busyAction, setBusyAction] = useState('');

  async function handlePreview(e) {
    e.preventDefault();
    setMessage('');
    setError('');
    setBusyAction('preview');
    try {
      const data = await licenseApi.previewLockedData({
        username: username.trim(),
        password,
      });
      setPassword('');
      onOpenDataBrowser(data);
    } catch (err) {
      setError(normalizeErrorMessage(err) || 'تعذر فتح شاشة استعراض البيانات');
    } finally {
      setBusyAction('');
    }
  }

  async function handleExport() {
    if (!username.trim() || !password) {
      setError('أدخل اسم المستخدم وكلمة المرور أولاً');
      return;
    }
    setMessage('');
    setError('');
    setBusyAction('export');
    try {
      const result = await licenseApi.exportAllData({ username: username.trim(), password });
      if (!result?.canceled) setMessage(`✓ تم حفظ البيانات في: ${result.path}`);
      setPassword('');
    } catch (err) {
      setError(normalizeErrorMessage(err) || 'تعذر تصدير البيانات');
    } finally {
      setBusyAction('');
    }
  }

  const busy = busyAction !== '';

  return (
    <form onSubmit={handlePreview} className="license-modal-form" style={{ marginTop: '20px' }}>
      <div className="license-input-panel">
        <span className="license-input-label">
          📊 استعراض وأخذ نسخة من كل بيانات المتجر بحساب مدير النظام:
        </span>
        <p className="hwid-help-note" style={{ marginTop: 0, marginBottom: '10px' }}>
          بياناتك محفوظة بالكامل على جهازك؛ يمكنك استعراض جميع الجداول وتصديرها سواء قررت الاستمرار وتفعيل البرنامج أم لا.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
          <input
            aria-label="اسم مستخدم المدير"
            className="form-input"
            placeholder="اسم المستخدم"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
          />
          <input
            aria-label="كلمة مرور المدير"
            type="password"
            className="form-input"
            placeholder="كلمة المرور"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </div>
      </div>
      {error && (
        <div className="license-modal-error" role="alert" style={{ marginTop: '10px' }}>
          <span>⚠️</span>
          <span>{error}</span>
        </div>
      )}
      {message && <p className="hwid-help-note" role="status">{message}</p>}
      <div className="license-export-actions">
        <button
          type="submit"
          className="license-btn-submit"
          style={{ flex: 1, justifyContent: 'center' }}
          disabled={busy}
        >
          {busyAction === 'preview' ? '⏳ جاري التحقق...' : '📊 استعراض البيانات وأخذ نسخة'}
        </button>
        <button
          type="button"
          className="license-btn-cancel"
          onClick={handleExport}
          disabled={busy}
        >
          {busyAction === 'export' ? '⏳ جاري التصدير...' : '📤 تصدير Excel مباشر'}
        </button>
      </div>
    </form>
  );
}

function lockHeading(verificationError, reason) {
  if (verificationError) {
    return {
      title: 'تعذر التحقق من وقت الترخيص',
      body: 'اتصل بالإنترنت ثم أعد المحاولة. لن تُحذف بيانات المتجر، ويمكنك استعراضها وتصديرها بالأسفل.',
    };
  }
  if (reason) {
    return {
      title: 'التفعيل متوقف',
      body: `${reason}. أرسل معرّف جهازك للدعم الفني لاستلام مفتاح جديد. بيانات المتجر محفوظة ويمكنك استعراضها وتصديرها بالأسفل.`,
    };
  }
  return {
    title: 'انتهت الفترة التجريبية (30 يوماً)',
    body: 'يرجى تفعيل البرنامج بواسطة مفتاح التفعيل الخاص بك لمتابعة الاستخدام. بيانات المتجر محفوظة ويمكنك استعراضها وتصديرها بالأسفل سواء قررت التفعيل أم لا.',
  };
}

function LicenseLockScreen({ hwid, error: verificationError, reason = '', onRetry, onActivateSuccess }) {
  const heading = lockHeading(verificationError, reason);
  const [serialKey, setSerialKey] = useState('');
  const [acceptedEula, setAcceptedEula] = useState(false);
  const [eulaOpen, setEulaOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [browserData, setBrowserData] = useState(null);

  function handleCopyHwid() {
    navigator.clipboard.writeText(hwid);
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  }

  async function handleActivate(e) {
    e.preventDefault();
    setError('');
    if (!serialKey.trim()) {
      setError('الرجاء إدخال مفتاح التفعيل');
      return;
    }

    setLoading(true);
    try {
      if (licenseApi.activateSoftware.isAvailable()) {
        const result = await licenseApi.activateSoftware(serialKey.trim(), eula.version);
        if (result?.success) {
          onActivateSuccess(result.status);
        }
      }
    } catch (err) {
      const friendlyMessage = normalizeErrorMessage(err);
      setError(friendlyMessage || 'مفتاح التفعيل غير صحيح. تأكد من صحة المفتاح المخصص لجهازك.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="license-lock-screen">
      <div className="license-lock-box">
        <div className="license-lock-header">
          <div className="license-lock-icon">🔒</div>
          <h2>{heading.title}</h2>
          <p>{heading.body}</p>
        </div>

        <div className="license-modal-content" style={{ padding: '24px 28px' }}>
          {error && (
            <div className="license-modal-error">
              <span>⚠️</span>
              <span>{error}</span>
            </div>
          )}

          {verificationError && (
            <div className="license-modal-error" role="alert">
              <span>⚠️</span>
              <span>{verificationError}</span>
            </div>
          )}

          {verificationError && (
            <button type="button" className="license-btn-submit" onClick={onRetry} disabled={loading}>
              إعادة التحقق من وقت الخادم
            </button>
          )}

          {/* Machine ID */}
          <div className="license-hwid-panel">
            <div className="license-hwid-header">
              <span>💻</span>
              <span>معرّف جهازك الفريد (Machine ID):</span>
            </div>
            <div className="license-hwid-display">
              <code className="hwid-code-text">{hwid || '---'}</code>
              <button
                type="button"
                className={`hwid-copy-action ${copied ? 'copied' : ''}`}
                onClick={handleCopyHwid}
                disabled={!hwid}
              >
                {copied ? '✓ تم النسخ' : '📋 نسخ الرمز'}
              </button>
            </div>
            <p className="hwid-help-note">
              أرسل هذا الرمز للمطور لاستلام مفتاح التفعيل المعتمد الخاص بهذا الجهاز.
            </p>
          </div>

          <form onSubmit={handleActivate} className="license-modal-form" style={{ marginTop: '8px' }}>
            <div className="license-input-panel">
              <label htmlFor="serial-key-input" className="license-input-label">
                <span>🔐 أدخل مفتاح التفعيل (Serial Key):</span>
              </label>
              <input
                id="serial-key-input"
                type="text"
                className="license-key-textbox"
                placeholder="الصق مفتاح التفعيل هنا (يبدأ بـ FOX1-)"
                value={serialKey}
                onChange={(e) => setSerialKey(e.target.value)}
                required
                spellCheck="false"
                autoComplete="off"
              />
            </div>

            {/* التفعيل هو لحظة إبرام العقد، فالموافقة شرط قبله ومتسجلة معاه. */}
            <div className="license-eula-panel" style={{ marginTop: '16px' }}>
              <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '13px', lineHeight: 1.8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={acceptedEula}
                  onChange={(e) => setAcceptedEula(e.target.checked)}
                  style={{ marginTop: '4px' }}
                />
                <span>{fillPlaceholders(eula.acceptanceText, EULA_VALUES)}</span>
              </label>
              <button
                type="button"
                className="hwid-copy-action"
                style={{ marginTop: '8px' }}
                onClick={() => setEulaOpen((value) => !value)}
              >
                {eulaOpen ? 'إخفاء نص العقد' : `اقرا ${eula.title} (نسخة ${eula.version})`}
              </button>
              {eulaOpen && (
                <LegalDocumentText
                  sections={eula.sections}
                  values={EULA_VALUES}
                  style={{ maxHeight: '260px', overflowY: 'auto', marginTop: '10px', textAlign: 'right' }}
                />
              )}
            </div>

            <button
              type="submit"
              className="license-btn-submit"
              style={{ width: '100%', justifyContent: 'center', marginTop: '20px', padding: '13px 24px', fontSize: '15px' }}
              disabled={loading || !serialKey.trim() || !acceptedEula}
            >
              {loading ? '⏳ جاري التحقق والتفعيل...' : '🚀 تفعيل البرنامج ومتابعة الاستخدام'}
            </button>
          </form>

          <ExportDataSection onOpenDataBrowser={setBrowserData} />

          <div style={{ textAlign: 'center', marginTop: '16px', fontSize: '11.5px', color: '#94a3b8' }}>
            foxcloud POS · نظام ERP متكامل متعدد القطاعات
          </div>
        </div>
      </div>

      {browserData && (
        <LicenseDataBrowser
          initialData={browserData}
          onClose={() => setBrowserData(null)}
        />
      )}
    </div>
  );
}

export default LicenseLockScreen;
