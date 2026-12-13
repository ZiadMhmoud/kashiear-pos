import { useCallback, useEffect, useState } from 'react';
import {
  acceptCloudCustomerSyncDisclosure,
  getCloudCustomerSyncDisclosure,
  revokeCloudCustomerSyncDisclosure,
} from '../../api/settings.js';
import disclosure from '../../../shared/cloudCustomerSyncDisclosure.json';
import { normalizeErrorMessage } from '../../utils/normalizeError.js';

const formatTime = (iso) => (iso ? new Date(iso).toLocaleString('ar-EG') : '—');

export default function CloudCustomerSyncDisclosureCard() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await getCloudCustomerSyncDisclosure());
    } catch (error) {
      setFeedback({ type: 'error', text: normalizeErrorMessage(error, 'تعذر قراءة حالة الإشعار') });
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function accept() {
    setBusy(true);
    setFeedback(null);
    try {
      setStatus(await acceptCloudCustomerSyncDisclosure());
      setFeedback({ type: 'success', text: 'تم تسجيل إقرار مسؤول المحل. ستتم مزامنة العملاء تلقائيًا.' });
    } catch (error) {
      setFeedback({ type: 'error', text: normalizeErrorMessage(error, 'تعذر تسجيل الإقرار') });
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!window.confirm('سيتم إيقاف المزامنة وحذف نسخة العملاء المرتبطة بهذا الجهاز من Cloudflare. يستمر الحذف بعد عودة الاتصال إذا تعذر الآن. هل تريد المتابعة؟')) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await revokeCloudCustomerSyncDisclosure();
      await refresh();
      setFeedback(result.success
        ? { type: 'success', text: `تم إيقاف المزامنة وحذف ${result.deletedCount} سجل من النسخة السحابية.` }
        : { type: 'error', text: result.error || 'توقفت المزامنة محليًا، لكن حذف النسخة السحابية ما زال معلقًا.' });
    } catch (error) {
      setFeedback({ type: 'error', text: normalizeErrorMessage(error, 'تعذر إيقاف المزامنة') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section style={{ background: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', padding: '24px', boxShadow: '0 2px 10px rgba(0,0,0,0.03)' }}>
      <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#1E293B', margin: '0 0 8px' }}>
        ☁️ {disclosure.title}
      </h3>
      <p style={{ color: '#64748B', fontSize: '13px', margin: '0 0 10px' }}>
        المزوّد: {disclosure.provider}. الغرض: {disclosure.purpose}
      </p>
      <ul style={{ color: '#334155', fontSize: '13px', lineHeight: 1.8, margin: '0 0 12px', paddingInlineStart: '22px' }}>
        {disclosure.fields.map((field) => <li key={field}>{field}</li>)}
      </ul>
      <p style={{ color: '#92400E', background: '#FFFBEB', borderRadius: '8px', padding: '10px', fontSize: '13px' }}>
        إقرار مسؤول المحل لا يُعد موافقة نيابة عن العملاء. على المنشأة عرض سياسة الخصوصية وتحديد الأساس القانوني المناسب قبل تفعيل الرفع.
      </p>
      {!status?.accepted && (
        <p style={{ color: '#64748B', fontSize: '13px' }}>
          لو استُخدمت نسخة أقدم من البرنامج، قد تكون لها نسخة عملاء سحابية سابقة. يمكنك حذفها قبل تفعيل المزامنة أو بدلًا منها.
        </p>
      )}
      {status?.accepted && (
        <p role="status" style={{ color: '#166534', fontSize: '13px' }}>
          المزامنة التلقائية مفعلة بإقرار نسخة {status.version} بتاريخ {formatTime(status.acceptedAt)}.
        </p>
      )}
      {status?.revocationPending && (
        <p role="alert" style={{ color: '#B91C1C', fontSize: '13px' }}>
          المزامنة متوقفة على هذا الجهاز، لكن حذف النسخة السحابية ينتظر الاتصال. أعد محاولة الحذف.
        </p>
      )}
      {!status?.accepted && !status?.revocationPending && (
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button type="button" className="primary-btn" disabled={busy || !status} onClick={accept}>
            {busy ? 'جارٍ التسجيل...' : 'أقر بالإشعار وأفعّل المزامنة'}
          </button>
          <button type="button" className="secondary-btn" disabled={busy || !status} onClick={revoke}>
            احذف أي نسخة سحابية سابقة ولا تفعّل المزامنة
          </button>
        </div>
      )}
      {(status?.accepted || status?.revocationPending) && (
        <button type="button" className="secondary-btn" disabled={busy} onClick={revoke}>
          {busy ? 'جارٍ الإيقاف والحذف...' : status.revocationPending ? 'أعد محاولة الحذف' : 'إيقاف المزامنة وحذف النسخة السحابية'}
        </button>
      )}
      {status?.revokedAt && !status.accepted && !status.revocationPending && (
        <p style={{ color: '#64748B', fontSize: '12px', marginTop: '10px' }}>
          آخر إيقاف وحذف مكتمل: {formatTime(status.revokedAt)}.
        </p>
      )}
      {feedback && (
        <p role={feedback.type === 'error' ? 'alert' : 'status'} style={{ marginTop: '10px', color: feedback.type === 'error' ? '#B91C1C' : '#166534' }}>
          {feedback.text}
        </p>
      )}
    </section>
  );
}
