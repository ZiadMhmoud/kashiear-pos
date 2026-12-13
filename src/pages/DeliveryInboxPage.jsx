import { useCallback, useEffect, useRef, useState } from 'react';
import * as deliveryApi from '../api/delivery.js';
import * as productsApi from '../api/products.js';
import LineIcon from '../components/icons/LineIcons.jsx';
import MacSheet from '../components/workshop/MacSheet.jsx';
import '../styles/delivery-inbox.css';

const TABS = [
  ['new', 'جديد', 'محتاج ردّك'],
  ['accepted', 'مقبول', 'بيتجهّز أو في الطريق'],
  ['rejected', 'مرفوض', 'اترفض أو اتلغى'],
];
const EMPTY = {
  new: ['مفيش طلبات جديدة دلوقتي', 'أول ما يوصل طلب من المتجر أو البوت هيظهر هنا، وتقدر تقبله أو ترفضه بضغطة.'],
  accepted: ['مفيش طلبات مقبولة', 'الطلبات اللي تقبلها هتفضل هنا لحد ما تخلص وتتسلّم.'],
  rejected: ['مفيش طلبات مرفوضة', 'أي طلب ترفضه هيتسجّل هنا بسببه.'],
};
// Label + chip tone per source, so a WhatsApp order reads differently from a web one.
const SOURCES = {
  whatsapp: ['واتساب', 'ok'],
  website: ['الموقع', 'brand'],
  phone: ['تليفون', 'mute'],
  talabat: ['طلبات', 'brand'],
  elmenus: ['إلمنيو', 'brand'],
  manual: ['يدوي', 'mute'],
};
const PAYMENTS = { cash: ['كاش عند الاستلام', 'mute'], online: ['مدفوع أونلاين', 'ok'] };
const UNITS = [[60, 'دقيقة', 'دقيقتين', 'دقايق'], [24, 'ساعة', 'ساعتين', 'ساعات'], [Infinity, 'يوم', 'يومين', 'أيام']];
const REFRESH_MS = 15_000;

/** "من 6 دقايق" for a timestamp. SQLite hands us "YYYY-MM-DD HH:MM:SS" in UTC with no zone marker. */
export function timeAgo(value, now = Date.now()) {
  if (!value) return '';
  const raw = String(value);
  const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`);
  if (!Number.isFinite(ms)) return '';
  let n = Math.floor((now - ms) / 60_000);
  if (n < 1) return 'دلوقتي';
  for (const [step, one, two, few] of UNITS) {
    if (n < step) return n === 1 ? `من ${one}` : n === 2 ? `من ${two}` : `من ${n} ${n <= 10 ? few : one}`;
    n = Math.floor(n / step);
  }
  return '';
}

const money = (n) => `${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;

export default function DeliveryInboxPage() {
  const [status, setStatus] = useState('new');
  const [orders, setOrders] = useState([]);
  const [counts, setCounts] = useState({ new: 0, accepted: 0, rejected: 0 });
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
  const newCount = counts.new;

  const load = useCallback(async () => {
    try {
      const lists = await Promise.all(TABS.map(([key]) => deliveryApi.getDeliveryOrders(key)));
      const byKey = Object.fromEntries(TABS.map(([key], i) => [key, Array.isArray(lists[i]) ? lists[i] : []]));
      setOrders(byKey[status]);
      const count = byKey.new.length;
      if (seenNew.current !== null && count > seenNew.current) beep();
      seenNew.current = count;
      setCounts({ new: count, accepted: byKey.accepted.length, rejected: byKey.rejected.length });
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
        <div className="dlv-titles">
          <h1>طلبات التوصيل <span className="dlv-live"><i aria-hidden="true" />الاستقبال شغّال</span></h1>
          <p>{newCount > 0 ? `عندك ${newCount} طلب جديد مستني ردّك` : 'مفيش طلبات جديدة مستنية ردّك'}</p>
        </div>
        <button type="button" className="dlv-btn" onClick={showInbox}>عنوان الاستقبال <LineIcon name="link" size={17} /></button>
      </header>

      {inboxUrl && <p className="dlv-inbox">عنوان استقبال الطلبات: <bdi dir="ltr">{inboxUrl}</bdi></p>}
      {error && <p className="dlv-error" role="alert">{error}</p>}

      <div className="dlv-tabs" role="tablist" aria-label="حالة الطلب">
        {TABS.map(([key, label, hint]) => (
          <button key={key} type="button" role="tab" aria-selected={status === key} className={`dlv-tab${status === key ? ' is-on' : ''}`} onClick={() => setStatus(key)}>
            <span className="dlv-tab-text"><b>{label}</b><small>{hint}</small></span>
            <span className="dlv-count">{counts[key]}</span>
          </button>
        ))}
      </div>

      {orders.length === 0 ? (
        <div className="dlv-empty">
          <span className="dlv-empty-icon"><LineIcon name="moped" size={38} strokeWidth={1.8} /></span>
          <strong>{EMPTY[status][0]}</strong>
          <p>{EMPTY[status][1]}</p>
          {status === 'new' && <button type="button" className="dlv-btn is-brand" onClick={showInbox}>اعرض عنوان الاستقبال</button>}
        </div>
      ) : (
        <ul className="dlv-list">
          {orders.map((order) => {
            const [sourceLabel, sourceTone] = SOURCES[order.source] || [order.source, 'mute'];
            const [payLabel, payTone] = PAYMENTS[order.payment_method] || [];
            return (
              <li key={order.id} className="dlv-card">
                <div className="dlv-top">
                  <span className="dlv-id">
                    <b>#{order.external_id}</b>
                    <span className={`dlv-chip is-${sourceTone}`}>{sourceLabel}</span>
                  </span>
                  {order.received_at && <time className="dlv-time" dateTime={order.received_at}>{timeAgo(order.received_at)}</time>}
                </div>

                <div className="dlv-body">
                  <div className="dlv-who">
                    <strong>{order.customer_name || 'بدون اسم'}</strong>
                    {order.phone && <span><LineIcon name="phone" size={16} /><bdi dir="ltr">{order.phone}</bdi></span>}
                    <span><LineIcon name="pin" size={16} />{order.address || <em>العنوان ناقص</em>}</span>
                  </div>

                  <ul className="dlv-items">
                    {order.items.map((item, i) => (
                      <li key={i} className={item.variant_id ? '' : 'is-unmatched'}>
                        <span className="dlv-qty">{item.quantity}×</span>
                        <span className="dlv-item-name">{item.name}{item.variant_id ? '' : ' (غير مربوط بالمنيو)'}</span>
                        {item.price != null && <span className="dlv-price">{money(item.price * item.quantity)}</span>}
                      </li>
                    ))}
                    {order.delivery_fee != null && (
                      <li className="dlv-fee"><span className="dlv-item-name">رسوم التوصيل</span><span className="dlv-price">{money(order.delivery_fee)}</span></li>
                    )}
                    {order.app_total != null && (
                      <li className="dlv-sum"><span className="dlv-item-name">الإجمالي</span><span className="dlv-total">{money(order.app_total)}</span></li>
                    )}
                  </ul>

                  {(payLabel || order.notes || order.reject_reason) && (
                    <div className="dlv-chips">
                      {payLabel && <span className={`dlv-chip is-${payTone}`}>{payLabel}</span>}
                      {order.notes && <span className="dlv-chip is-note">ملاحظة: {order.notes}</span>}
                      {order.status === 'rejected' && order.reject_reason && <span className="dlv-chip is-bad">سبب الرفض: {order.reject_reason}</span>}
                    </div>
                  )}
                </div>

                {order.status === 'new' && (
                  <div className="dlv-actions">
                    <button type="button" className="dlv-btn is-dark" disabled={busy} onClick={() => startAccept(order)}>قبول الطلب <LineIcon name="check" size={18} /></button>
                    <button type="button" className="dlv-btn is-danger" disabled={busy} onClick={() => setRejecting(order)}>رفض</button>
                    {order.phone && (
                      <a className="dlv-btn dlv-call" href={`tel:${order.phone}`} aria-label={`اتصل بـ ${order.customer_name || order.phone}`}><LineIcon name="phone" size={18} /></a>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {deciding && (
        <MacSheet title="قبول الطلب" subtitle={`${(SOURCES[deciding.source] || [deciding.source])[0]} #${deciding.external_id}`} onClose={() => setDeciding(null)}>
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
