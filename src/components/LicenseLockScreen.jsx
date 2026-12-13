import { useState } from 'react';
import { normalizeErrorMessage } from '../utils/normalizeError';
import * as licenseApi from '../api/license.js';
import eula from '../../shared/eula.json';
import LegalDocumentText, { fillPlaceholders } from './LegalDocumentText.jsx';
import LicenseDataBrowser from './LicenseDataBrowser.jsx';
import Icon from './LockIcon.jsx';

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
    <form onSubmit={handlePreview} className="license-modal-form lk-export">
      <h3 className="lk-step-title">
        <span className="lk-step-num">2</span>
        <span>استعراض وأخذ نسخة من بيانات المتجر</span>
      </h3>
      <p className="lk-step-hint">
        سجّل دخول بحساب مدير النظام لاستعراض كل الجداول وتصديرها، سواء قررت الاستمرار وتفعيل البرنامج أو لا.
      </p>
      <div className="lk-fields">
        <label className="lk-field">
          <span>اسم المستخدم</span>
          <input
            aria-label="اسم مستخدم المدير"
            className="form-input"
            placeholder="admin"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label className="lk-field">
          <span>كلمة المرور</span>
          <input
            aria-label="كلمة مرور المدير"
            type="password"
            className="form-input"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
      </div>
      {error && (
        <div className="license-modal-error" role="alert">
          <span>⚠️</span>
          <span>{error}</span>
        </div>
      )}
      {message && <p className="hwid-help-note" role="status">{message}</p>}
      <div className="license-export-actions">
        <button type="submit" className="lk-btn-dark" disabled={busy}>
          <Icon name="chart" />
          {busyAction === 'preview' ? 'جاري التحقق...' : 'استعراض البيانات وأخذ نسخة'}
        </button>
        <button type="button" className="license-btn-cancel" onClick={handleExport} disabled={busy}>
          <Icon name="sheet" />
          {busyAction === 'export' ? 'جاري التصدير...' : 'تصدير Excel مباشر'}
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
    body: 'فعّل البرنامج بمفتاح التفعيل الخاص بك عشان تكمل شغلك. بيانات المتجر محفوظة، وتقدر تستعرضها وتصدّرها سواء قررت التفعيل أو لا.',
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

  const canActivate = serialKey.trim() && acceptedEula;
  const isDefaultLock = !verificationError && !reason;

  return (
    <div className="license-lock-screen">
      <div className="lk-shell">
        <aside className="lk-side">
          <div className="lk-brand">
            <span className="lk-brand-logo"><Icon name="fox" /></span>
            <div>
              <strong>foxcloud POS</strong>
              <small>نظام ERP متكامل متعدد القطاعات</small>
            </div>
          </div>

          <span className="lk-badge"><Icon name="lock" /> البرنامج مقفول مؤقتًا</span>
          <div className="license-lock-header">
            <h2>{heading.title}</h2>
            <p>{heading.body}</p>
          </div>

          {isDefaultLock && (
            <div className="lk-trial">
              <div className="lk-trial-row">
                <span>الفترة التجريبية</span>
                <b>30 / 30 يومًا</b>
              </div>
              <div className="lk-trial-bar"><i /></div>
              <small>انتهت المدة — مطلوب التفعيل للمتابعة</small>
            </div>
          )}

          <ul className="lk-points">
            <li><span><Icon name="shield" /></span>بياناتك محفوظة بالكامل على جهازك</li>
            <li><span><Icon name="monitor" /></span>مفتاح التفعيل مرتبط بمعرّف جهازك الفريد</li>
            <li><span><Icon name="download" /></span>تقدر تاخد نسخة Excel من كل الجداول في أي وقت</li>
          </ul>
          <div className="lk-side-foot">© foxcloud POS</div>
        </aside>

        <main className="lk-main">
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

          <form onSubmit={handleActivate} className="license-modal-form lk-activate">
            <h3 className="lk-step-title">
              <span className="lk-step-num">1</span>
              <span>تفعيل البرنامج</span>
            </h3>

            <div className="license-hwid-panel">
              <div className="license-hwid-header">معرّف جهازك الفريد (Machine ID)</div>
              <div className="license-hwid-display">
                <code className="hwid-code-text">{hwid || '---'}</code>
                <button
                  type="button"
                  className={`hwid-copy-action ${copied ? 'copied' : ''}`}
                  onClick={handleCopyHwid}
                  disabled={!hwid}
                >
                  <Icon name={copied ? 'check' : 'copy'} />
                  {copied ? 'تم النسخ' : 'نسخ الرمز'}
                </button>
              </div>
              <p className="hwid-help-note">
                ابعت الرمز ده للمطور عشان تستلم مفتاح التفعيل المعتمد لجهازك.
              </p>
            </div>

            <div className="license-input-panel">
              <label htmlFor="serial-key-input" className="license-input-label">
                مفتاح التفعيل (Serial Key)
              </label>
              <input
                id="serial-key-input"
                type="text"
                dir="ltr"
                className="license-key-textbox"
                placeholder="FOX1-XXXX-XXXX-XXXX"
                value={serialKey}
                onChange={(e) => setSerialKey(e.target.value)}
                required
                spellCheck="false"
                autoComplete="off"
              />
            </div>

            {/* التفعيل هو لحظة إبرام العقد، فالموافقة شرط قبله ومتسجلة معاه. */}
            <div className="license-eula-panel">
              <label className="lk-eula-check">
                <input
                  type="checkbox"
                  checked={acceptedEula}
                  onChange={(e) => setAcceptedEula(e.target.checked)}
                />
                <span>{fillPlaceholders(eula.acceptanceText, EULA_VALUES)}</span>
              </label>
              <button
                type="button"
                className="lk-link"
                onClick={() => setEulaOpen((value) => !value)}
              >
                <Icon name="doc" />
                {eulaOpen ? 'إخفاء نص العقد' : `اقرأ ${eula.title} (نسخة ${eula.version})`}
              </button>
              {eulaOpen && (
                <LegalDocumentText
                  sections={eula.sections}
                  values={EULA_VALUES}
                  style={{ maxHeight: '260px', overflowY: 'auto', marginTop: '10px', textAlign: 'right' }}
                />
              )}
            </div>

            <button type="submit" className="license-btn-submit lk-activate-btn" disabled={loading || !canActivate}>
              <Icon name={canActivate ? 'check' : 'lock'} />
              {loading ? 'جاري التحقق والتفعيل...' : 'تفعيل البرنامج ومتابعة الاستخدام'}
            </button>
            {!canActivate && !loading && (
              <p className="lk-activate-hint">أدخل مفتاح التفعيل ووافق على الاتفاقية عشان يتفعّل الزر</p>
            )}
          </form>

          <ExportDataSection onOpenDataBrowser={setBrowserData} />
        </main>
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
