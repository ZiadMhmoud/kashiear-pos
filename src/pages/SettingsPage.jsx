import { useState, useEffect, useMemo, useRef } from 'react';
import { useSettings } from '../contexts/SettingsContext.jsx';
import { useBusinessProfile } from '../contexts/BusinessProfileContext.jsx';
import Modal from '../components/Modal.jsx';
import PrinterSettingsCard from '../components/settings/PrinterSettingsCard.jsx';
import AddonsSettingsCard from '../components/settings/AddonsSettingsCard.jsx';
import RestaurantSettingsCard from '../components/settings/RestaurantSettingsCard.jsx';
import LoyaltySettingsCard from '../components/settings/LoyaltySettingsCard.jsx';
import ReturnPolicySettingsCard from '../components/settings/ReturnPolicySettingsCard.jsx';
import CloudSyncSettingsCard from '../components/settings/CloudSyncSettingsCard.jsx';
import EInvoiceSettingsCard from '../components/settings/EInvoiceSettingsCard.jsx';
import PrivacyPolicyCard from '../components/settings/PrivacyPolicyCard.jsx';
import CloudCustomerSyncDisclosureCard from '../components/settings/CloudCustomerSyncDisclosureCard.jsx';
import EulaCard from '../components/settings/EulaCard.jsx';
import LicenseCertificateCard from '../components/settings/LicenseCertificateCard.jsx';
import ExternalBackupCard from '../components/settings/ExternalBackupCard.jsx';
import UpdatesPage from './UpdatesPage.jsx';
import LegalKeyCard from '../components/settings/LegalKeyCard.jsx';
import RestoreKeyPrompt from '../components/settings/RestoreKeyPrompt.jsx';
import '../styles/settingsGlass.css';

const FORM_KEYS = ['store_name', 'store_tagline', 'store_phone', 'store_address', 'store_logo', 'receipt_footer'];

// One stroke path per nav item (24x24 icons).
const NAV_ICONS = {
  identity: 'M3 9l9-6 9 6v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM9 21V12h6v9',
  printing: 'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z',
  loyalty: 'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z',
  addons: 'M12 5v14M5 12h14',
  backup: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  sync: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
  einvoice: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5',
  legal: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
};

function Icon({ d, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function pickForm(settings) {
  return Object.fromEntries(FORM_KEYS.map((key) => [key, settings?.[key] || '']));
}

function SettingsPage() {
  const { settings, saveSettings, uploadLogo, backupDatabase, restoreDatabase } = useSettings();
  const { configuration } = useBusinessProfile();
  const isLawFirm = configuration?.profile?.key === 'law_firm';
  const isRestaurant = configuration?.profile?.key === 'cafe_restaurant';

  const [formData, setFormData] = useState(() => pickForm(settings));
  const [saving, setSaving] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupError, setBackupError] = useState(null);
  const [keyPrompt, setKeyPrompt] = useState(null);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [activeSection, setActiveSection] = useState('identity');
  const sectionRefs = useRef({});

  const sections = useMemo(() => [
    { id: 'identity', label: 'الهوية والفاتورة', show: true },
    { id: 'printing', label: 'الطباعة والدرج', show: !isLawFirm },
    { id: 'loyalty', label: 'الولاء والمرتجعات', show: !isLawFirm },
    { id: 'addons', label: 'الإضافات', show: !isLawFirm },
    { id: 'backup', label: 'النسخ الاحتياطي', show: true },
    { id: 'sync', label: 'الربط والمزامنة', show: true },
    { id: 'einvoice', label: 'الفاتورة الإلكترونية', show: true },
    { id: 'legal', label: 'الترخيص والقانوني', show: true },
  ].filter((section) => section.show), [isLawFirm]);

  // Mirror the store settings into the identity form whenever they change.
  useEffect(() => {
    if (settings) setFormData(pickForm(settings));
  }, [settings]);

  // Highlight the nav item of the section being read.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (visible) setActiveSection(visible.target.id.replace('stg-', ''));
    }, { rootMargin: '-15% 0px -70% 0px' });
    Object.values(sectionRefs.current).forEach((node) => node && observer.observe(node));
    return () => observer.disconnect();
  }, [sections]);

  const dirty = FORM_KEYS.some((key) => (settings?.[key] || '') !== formData[key]);

  const goTo = (id) => {
    setActiveSection(id);
    sectionRefs.current[id]?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const flash = (message) => {
    setFeedbackMsg(message);
    setTimeout(() => setFeedbackMsg(null), 4000);
  };

  const handleSave = async (e) => {
    e?.preventDefault();
    setSaving(true);
    setFeedbackMsg(null);

    const res = await saveSettings(formData);
    setSaving(false);

    flash(res?.success
      ? { type: 'success', text: isLawFirm ? 'تم حفظ بيانات مكتب المحاماة بنجاح' : 'تم حفظ وتحديث إعدادات المحل بنجاح' }
      : { type: 'error', text: res?.error || 'حدث خطأ أثناء حفظ الإعدادات' });
  };

  const handleUploadLogo = async () => {
    try {
      const res = await uploadLogo();
      if (res?.success && res?.dataUrl) {
        setFormData((prev) => ({ ...prev, store_logo: res.dataUrl }));
        flash({ type: 'success', text: isLawFirm ? 'تم تحديث شعار المكتب بنجاح' : 'تم تحديث شعار المحل بنجاح' });
      }
    } catch (err) {
      setFeedbackMsg({ type: 'error', text: err.message || 'فشل تحميل الشعار' });
    }
  };

  const handleBackup = async () => {
    setBackupLoading(true);
    setBackupError(null);
    try {
      const res = await backupDatabase();
      if (res?.success) {
        setFeedbackMsg({ type: 'success', text: `تم تصدير النسخة الاحتياطية بنجاح إلى: ${res.filePath || res.path}` });
      } else if (!res?.canceled) {
        setFeedbackMsg(null);
        setBackupError(res?.message || 'فشل النسخ الاحتياطي');
      }
    } catch (err) {
      setFeedbackMsg(null);
      setBackupError(err.message || 'فشل النسخ الاحتياطي');
    } finally {
      setBackupLoading(false);
    }
  };

  const retryBackup = async () => {
    setBackupError(null);
    await handleBackup();
  };

  // The restore of a backup sealed by another PC's key, once the owner typed the recovery key.
  const restoreWithKey = async (recoveryKey) => {
    const res = await restoreDatabase({ sourceFile: keyPrompt.sourceFile, recoveryKey });
    if (res?.needsRecoveryKey) {
      setKeyPrompt({ sourceFile: res.sourceFile });
      throw new Error('المفتاح مش مقبول، جرّب تاني');
    }
    setKeyPrompt(null);
    setFeedbackMsg({ type: 'success', text: 'تمت استعادة قاعدة البيانات بنجاح! يرجى إعادة فحص الشاشات.' });
  };

  const handleRestore = async () => {
    if (!window.confirm('تحذير هام: استعادة قاعدة البيانات ستستبدل البيانات الحالية ببيانات النسخة المختارة. هل أنت متأكد من المتابعة؟')) {
      return;
    }
    setRestoreLoading(true);
    try {
      const res = await restoreDatabase();
      if (res?.needsRecoveryKey) {
        setKeyPrompt({ sourceFile: res.sourceFile });
      } else if (res?.success) {
        setFeedbackMsg({ type: 'success', text: 'تمت استعادة قاعدة البيانات بنجاح! يرجى إعادة فحص الشاشات.' });
      }
    } catch (err) {
      setFeedbackMsg({ type: 'error', text: `فشل الاستعادة: ${err.message}` });
    } finally {
      setRestoreLoading(false);
    }
  };

  const section = (id, title, children) => (
    <section id={`stg-${id}`} ref={(node) => { sectionRefs.current[id] = node; }} className="stg-sec" aria-label={title}>
      <h2 className="stg-sec__title">{title}</h2>
      {children}
    </section>
  );

  const paper = settings.receipt_paper_size === '58mm' ? '58mm' : '80mm';

  return (
    <div className="stg settings-page-wrapper" dir="rtl">
      <div className="stg-bg" aria-hidden="true"><i /><i /><i /></div>

      <div className="stg-wrap">
        <header className="stg-head">
          <div className="stg-head__title">
            <span className="stg-head__icon"><Icon d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" size={28} /></span>
            <div>
              <h1>{isLawFirm ? 'إعدادات مكتب المحاماة' : 'الإعدادات والتخصيص'}</h1>
              <p>{isLawFirm
                ? 'بيانات المكتب وشعاره والنسخ الاحتياطي والترخيص في مكان واحد'
                : 'اسم المحل، الفاتورة، الطباعة، النسخ الاحتياطي والترخيص في مكان واحد'}</p>
            </div>
          </div>
          <div className="stg-head__actions">
            <span className={`stg-state${dirty ? ' is-dirty' : ''}`} role="status">
              <i />{dirty ? 'فيه تغييرات غير محفوظة' : 'كل التغييرات محفوظة'}
            </span>
            <button type="button" className="stg-btn" disabled={!dirty || saving} onClick={() => setFormData(pickForm(settings))}>تراجع</button>
            <button type="button" className="stg-btn--primary" onClick={handleSave} disabled={saving || !dirty}>
              {saving ? 'جاري الحفظ...' : 'حفظ التغييرات'}
            </button>
          </div>
        </header>

        {feedbackMsg && (
          <div className={`stg-banner stg-banner--${feedbackMsg.type}`} role={feedbackMsg.type === 'error' ? 'alert' : 'status'}>
            {feedbackMsg.text}
          </div>
        )}

        <div className={`stg-shell${isLawFirm ? ' stg-shell--solo' : ''}`}>
          <nav className="stg-glass stg-nav" aria-label="أقسام الإعدادات">
            {sections.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`stg-nav__item${activeSection === item.id ? ' is-active' : ''}`}
                aria-current={activeSection === item.id ? 'true' : undefined}
                onClick={() => goTo(item.id)}
              >
                <Icon d={NAV_ICONS[item.id]} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <main className="stg-main">
            {section('identity', 'الهوية والفاتورة', (
              <>
                <div className="stg-card">
                  <div className="stg-card__head">
                    <h2>{isLawFirm ? 'هوية مكتب المحاماة' : 'هوية ومسمى المحل'}</h2>
                    {!isLawFirm && <span className="stg-chip">يظهر على الفاتورة</span>}
                  </div>
                  <div className="stg-logo">
                    <div className="stg-logo__side">
                      <span className="stg-logo__box">
                        {formData.store_logo
                          ? <img src={formData.store_logo} alt="الشعار" />
                          : <Icon d={NAV_ICONS.identity} size={40} />}
                      </span>
                      <button type="button" className="stg-btn" onClick={handleUploadLogo}>اختيار الشعار</button>
                      {formData.store_logo && (
                        <button type="button" className="stg-btn stg-btn--bad" onClick={() => setFormData((prev) => ({ ...prev, store_logo: '' }))}>إزالة</button>
                      )}
                    </div>
                    <div className="stg-grid2" style={{ flexGrow: 1 }}>
                      <div className="form-group">
                        <label className="form-label" htmlFor="stg-store-name">{isLawFirm ? 'اسم مكتب المحاماة' : 'اسم المحل التجاري'}</label>
                        <input id="stg-store-name" type="text" name="store_name" className="form-input" required
                          placeholder={isLawFirm ? 'مثال: مكتب الأستاذ / شركة المحاماة' : 'اسم المحل'}
                          value={formData.store_name} onChange={handleChange} />
                      </div>
                      <div className="form-group">
                        <label className="form-label" htmlFor="stg-store-tagline">{isLawFirm ? 'وصف المكتب' : 'الوصف القصير'}</label>
                        <input id="stg-store-tagline" type="text" name="store_tagline" className="form-input"
                          placeholder="مثال: قهوة مختصة وحلويات" value={formData.store_tagline} onChange={handleChange} />
                      </div>
                      <div className="form-group">
                        <label className="form-label" htmlFor="stg-store-phone">رقم الهاتف / واتساب</label>
                        <input id="stg-store-phone" type="text" name="store_phone" className="form-input"
                          placeholder="مثال: 01012345678" value={formData.store_phone} onChange={handleChange} />
                      </div>
                      <div className="form-group">
                        <label className="form-label" htmlFor="stg-store-address">العنوان بالتفصيل</label>
                        <input id="stg-store-address" type="text" name="store_address" className="form-input"
                          placeholder="مثال: شارع الجمهورية - أمام مول النصر" value={formData.store_address} onChange={handleChange} />
                      </div>
                      {!isLawFirm && (
                        <div className="form-group stg-span2">
                          <label className="form-label" htmlFor="stg-receipt-footer">تذييل الفاتورة وسياسة الاسترجاع</label>
                          <textarea id="stg-receipt-footer" name="receipt_footer" className="form-input" rows="3"
                            placeholder="الاستبدال والاسترجاع خلال 14 يوماً مع إحضار أصل الفاتورة..."
                            value={formData.receipt_footer} onChange={handleChange} />
                          <span className="form-helper">تظهر هذه الرسالة أسفل كل إيصال مطبوع للزبون.</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </>
            ))}

            {!isLawFirm && section('printing', 'الطباعة والدرج', (
              <>
                <PrinterSettingsCard />
                {isRestaurant && <RestaurantSettingsCard />}
              </>
            ))}

            {!isLawFirm && section('loyalty', 'الولاء والمرتجعات', (
              <>
                <LoyaltySettingsCard />
                <ReturnPolicySettingsCard />
              </>
            ))}

            {!isLawFirm && section('addons', 'الإضافات', <AddonsSettingsCard />)}

            {section('backup', 'النسخ الاحتياطي', (
              <>
                <ExternalBackupCard />
                {isLawFirm && <LegalKeyCard />}
                <div className="stg-card">
                  <div className="stg-row">
                    <div>
                      <h2>النسخ الاحتياطي وأمان البيانات</h2>
                      <p>
                        {isLawFirm
                          ? 'احمِ بيانات القضايا والموكلين والمستندات بأخذ نسخ احتياطية دورية.'
                          : 'احمِ بيانات المبيعات والمخزون والعملاء والموردين بنسخ احتياطية دورية على فلاشة أو قرص خارجي.'}
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                      <button type="button" className="stg-btn stg-btn--ok" onClick={handleBackup} disabled={backupLoading}>
                        {backupLoading ? 'جاري التصدير...' : 'تصدير نسخة احتياطية (.db)'}
                      </button>
                      <button type="button" className="stg-btn stg-btn--bad" onClick={handleRestore} disabled={restoreLoading}>
                        {restoreLoading ? 'جاري الاستعادة...' : 'استعادة من نسخة سابقة'}
                      </button>
                    </div>
                  </div>
                </div>
                <UpdatesPage embedded />
              </>
            ))}

            {section('sync', 'الربط والمزامنة', <CloudSyncSettingsCard />)}
            {section('einvoice', 'الفاتورة الإلكترونية', <EInvoiceSettingsCard />)}
            {section('legal', 'الترخيص والقانوني', (
              <>
                <LicenseCertificateCard />
                <PrivacyPolicyCard />
                <CloudCustomerSyncDisclosureCard />
                <EulaCard />
              </>
            ))}
          </main>

          {/* Receipt preview is only relevant to sectors that use POS receipts. */}
          {!isLawFirm && (
            <aside className="stg-glass stg-preview" aria-label="معاينة الفاتورة">
              <div className="stg-preview__head">
                <span>معاينة حيّة للفاتورة</span>
                <span className="stg-preview__size">{paper}</span>
              </div>
              <div className="stg-paper">
                <div className="stg-paper__top">
                  {formData.store_logo && <img className="stg-paper__logo" src={formData.store_logo} alt="" />}
                  <div className="stg-paper__name">{formData.store_name || 'اسم المحل التجاري'}</div>
                  {formData.store_tagline && <div className="stg-paper__muted">{formData.store_tagline}</div>}
                  {(formData.store_phone || formData.store_address) && (
                    <div className="stg-paper__muted" style={{ marginTop: '4px' }}>
                      {[formData.store_phone, formData.store_address].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
                <div className="stg-paper__meta"><span>فاتورة #1042</span><span>{new Date().toLocaleDateString('ar-EG')}</span></div>
                <div className="stg-paper__lines">
                  <div className="stg-paper__line"><span>قميص كاجوال (L - أزرق)</span><b>350.00</b></div>
                  <div className="stg-paper__line"><span>بنطلون جينز (32 - أسود)</span><b>450.00</b></div>
                </div>
                <div className="stg-paper__total"><span>الإجمالي</span><span>800.00 ج.م</span></div>
                <div className="stg-paper__foot">{formData.receipt_footer || 'شكراً لزيارتكم!'}</div>
                <div className="stg-paper__code">|||| || ||||| |||| |||</div>
              </div>
              <p className="stg-preview__note">المعاينة بتتغيّر مع كل تعديل في الهوية والتذييل</p>
            </aside>
          )}
        </div>
      </div>

      {keyPrompt && <RestoreKeyPrompt onSubmit={restoreWithKey} onCancel={() => setKeyPrompt(null)} />}

      {backupError && (
        <Modal
          title="فشل النسخ الاحتياطي"
          onClose={() => setBackupError(null)}
          actions={(
            <>
              <button type="button" className="secondary-btn" onClick={() => setBackupError(null)}>إغلاق</button>
              <button type="button" className="primary-btn" onClick={retryBackup} disabled={backupLoading}>
                {backupLoading ? 'جاري المحاولة...' : 'إعادة المحاولة'}
              </button>
            </>
          )}
        >
          <p style={{ margin: '0 0 12px 0', fontWeight: '600', color: 'var(--color-danger)' }}>{backupError}</p>
          {(backupError.includes('full') || backupError.includes('ممتلئ')) && (
            <p style={{ lineHeight: 1.6 }}>
              مساحة القرص (C:) ممتلئة تقريباً. عند فتح نافذة الحفظ اختر القرص (D:) أو فلاشة USB خارجية.
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}

export default SettingsPage;
