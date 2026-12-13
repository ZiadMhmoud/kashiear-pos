import { useCallback, useEffect, useRef, useState } from 'react';
import * as deliveryApi from '../api/delivery.js';
import * as productsApi from '../api/products.js';
import MacSheet from '../components/workshop/MacSheet.jsx';
import '../styles/delivery-inbox.css';

const TABS = [
  ['new', 'جديد'],
  ['accepted', 'مقبول'],
  ['rejected', 'مرفوض'],
];
const SOURCE_LABEL = { talabat: 'طلبات', elmenus: 'إلمنيو', manual: 'يدوي' };
const REFRESH_MS = 15_000;

export default function DeliveryInboxPage() {
  const [status, setStatus] = useState('new');
  const [orders, setOrders] = useState([]);
  const [newCount, setNewCount] = useState(0);
  const [variants, setVariants] = useState([]);
  const [deciding, setDeciding] = useState(null); // order being accepted
  const [mappings, setMappings] = useState({});
  const [details, setDetails] = useState({ name: '', phone: '', address: '' });
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  const [inboxUrl, setInboxUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const seenNew = useRef(null);

  const load = useCallback(async () => {
    try {
      const list = await deliveryApi.getDeliveryOrders(status);
      setOrders(Array.isArray(list) ? list : []);
      const fresh = await deliveryApi.getDeliveryOrders('new');
      const count = Array.isArray(fresh) ? fresh.length : 0;
      if (seenNew.current !== null && count > seenNew.current) beep();
      seenNew.current = count;
      setNewCount(count);
      setError('');
    } catch (err) { setError(err.message || 'تعذر تحميل الطلبات'); }
  }, [status]);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  async function run(fn) {
    if (busy) return null;
    setBusy(true);
    try { const out = await fn(); setError(''); await load(); return out; } catch (err) { setError(err.message || 'تعذر تنفيذ العملية'); return null; } finally { setBusy(false); }
  }

  async function startAccept(order) {
    setDeciding(order);
    setMappings({});
    setDetails({ name: order.customer_name || '', phone: order.phone || '', address: order.address || '' });
    if (order.items.some((item) => !item.variant_id) && variants.length === 0) {
      try {
        const list = await productsApi.getAllProductsWithVariants();
        setVariants((Array.isArray(list) ? list : []).flatMap((p) => (p.variants || []).map((v) => ({
          id: v.id, name: [p.name, v.name || v.variant_name].filter(Boolean).join(' - '),
        }))));
      } catch { setVariants([]); }
    }
  }

  async function confirmAccept(e) {
    e.preventDefault();
    const out = await run(async () => {
      await deliveryApi.updateDeliveryOrderDetails({ id: deciding.id, data: details });
      return deliveryApi.acceptDeliveryOrder({ id: deciding.id, mappings });
    });
    if (out) setDeciding(null);
  }

  async function confirmReject(e) {
    e.preventDefault();
    const out = await run(() => deliveryApi.rejectDeliveryOrder({ id: rejecting.id, reason }));
    if (out) { setRejecting(null); setReason(''); }
  }

  async function showInbox() {
    try { setInboxUrl((await deliveryApi.getDeliveryInbox())?.url || ''); setError(''); } catch (err) { setError(err.message || 'تعذر جلب عنوان الاستقبال'); }
  }

  return (
    <div className="dlv" dir="rtl">
      <header className="dlv-head">
        <div>
          <h1>طلبات التوصيل</h1>
          <p>{newCount > 0 ? `${newCount} طلب جديد في الانتظار` : 'مفيش طلبات جديدة'}</p>
        </div>
        <button type="button" className="dlv-btn" onClick={showInbox}>عنوان الاستقبال</button>
      </header>

      {inboxUrl && (
        <p className="dlv-inbox">عنوان استقبال الطلبات: <bdi dir="ltr">{inboxUrl}</bdi></p>
      )}
      {error && <p className="dlv-error" role="alert">{error}</p>}

      <div className="dlv-tabs" role="tablist" aria-label="حالة الطلب">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={status === key} className={`dlv-tab${status === key ? ' is-on' : ''}`} onClick={() => setStatus(key)}>
            {label}{key === 'new' && newCount > 0 ? <span className="dlv-count">{newCount}</span> : null}
          </button>
        ))}
      </div>

      {orders.length === 0 ? (
        <p className="dlv-empty">مفيش طلبات هنا.</p>
      ) : (
        <ul className="dlv-list">
          {orders.map((order) => (
            <li key={order.id} className="dlv-card">
              <div className="dlv-top">
                <b>{SOURCE_LABEL[order.source] || order.source} #{order.external_id}</b>
                {order.app_total != null && <span className="dlv-total">{order.app_total} ج.م</span>}
              </div>
              <div className="dlv-meta">
                {order.customer_name || 'بدون اسم'}{order.phone ? <> · <bdi dir="ltr">{order.phone}</bdi></> : null}
                {order.address ? <> · {order.address}</> : <> · <em>العنوان ناقص</em></>}
              </div>
              <ul className="dlv-items">
                {order.items.map((item, i) => (
                  <li key={i} className={item.variant_id ? '' : 'is-unmatched'}>
                    {item.quantity} × {item.name}{item.variant_id ? '' : ' (غير مربوط بالمنيو)'}
                  </li>
                ))}
              </ul>
              {order.notes && <small className="dlv-notes">{order.notes}</small>}
              {order.status === 'rejected' && order.reject_reason && <small className="dlv-notes">سبب الرفض: {order.reject_reason}</small>}
              {order.status === 'new' && (
                <div className="dlv-actions">
                  <button type="button" className="dlv-btn is-primary" disabled={busy} onClick={() => startAccept(order)}>قبول</button>
                  <button type="button" className="dlv-btn is-danger" disabled={busy} onClick={() => setRejecting(order)}>رفض</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {deciding && (
        <MacSheet title="قبول الطلب" subtitle={`${SOURCE_LABEL[deciding.source] || deciding.source} #${deciding.external_id}`} onClose={() => setDeciding(null)}>
          <form className="wk-form" onSubmit={confirmAccept}>
            <label className="wk-field"><span>اسم العميل</span><input maxLength={80} value={details.name} onChange={(e) => setDetails({ ...details, name: e.target.value })} /></label>
            <label className="wk-field"><span>الموبايل</span><input required dir="ltr" inputMode="tel" maxLength={20} value={details.phone} onChange={(e) => setDetails({ ...details, phone: e.target.value })} /></label>
            <label className="wk-field"><span>العنوان</span><input required maxLength={200} value={details.address} onChange={(e) => setDetails({ ...details, address: e.target.value })} /></label>
            {deciding.items.map((item, index) => !item.variant_id && (
              <label key={index} className="wk-field">
                <span>اربط &quot;{item.name}&quot; بصنف من المنيو</span>
                <select required value={mappings[index] || ''} onChange={(e) => setMappings({ ...mappings, [index]: e.target.value })}>
                  <option value="">اختر الصنف</option>
                  {variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
              </label>
            ))}
            {error && <p className="wk-error" role="alert">{error}</p>}
            <footer>
              <button type="button" className="wk-btn" onClick={() => setDeciding(null)}>إلغاء</button>
              <button type="submit" className="wk-btn is-primary" disabled={busy}>{busy ? '...' : 'قبول وإرسال للمطبخ'}</button>
            </footer>
          </form>
        </MacSheet>
      )}

      {rejecting && (
        <MacSheet title="رفض الطلب" subtitle={`#${rejecting.external_id}`} onClose={() => setRejecting(null)}>
          <form className="wk-form" onSubmit={confirmReject}>
            <label className="wk-field"><span>سبب الرفض</span><input maxLength={120} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: الصنف خلص" /></label>
            {error && <p className="wk-error" role="alert">{error}</p>}
            <footer>
              <button type="button" className="wk-btn" onClick={() => setRejecting(null)}>رجوع</button>
              <button type="submit" className="wk-btn is-primary" disabled={busy}>{busy ? '...' : 'تأكيد الرفض'}</button>
            </footer>
          </form>
        </MacSheet>
      )}
    </div>
  );
}

function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    osc.frequency.value = 880;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch { /* sound is a nicety, never an error */ }
}
