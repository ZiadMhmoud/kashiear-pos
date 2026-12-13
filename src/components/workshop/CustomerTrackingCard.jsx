import { useCallback, useEffect, useRef, useState } from 'react';
import * as workshopApi from '../../api/enterprise.js';
import { openWhatsapp } from '../../utils/whatsapp.js';
import { makeIdempotencyKey } from '../../utils/idempotencyKey.js';
import LineIcon from '../icons/LineIcons.jsx';
import { BarcodeIcon } from '../icons/PosIcons.jsx';
import MacSheet from './MacSheet.jsx';

const MAX_SIDE = 960;

// Shrinks a camera photo to a small JPEG: the customer's phone only needs a preview, and the Worker caps the snapshot size.
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const q of [0.72, 0.6, 0.48, 0.36]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length <= 200_000) return url;
  }
  throw new Error('الصورة كبيرة جدًا حتى بعد التصغير');
}

export default function CustomerTrackingCard({ order, busy, onChanged, notify }) {
  const [photos, setPhotos] = useState([]);
  const [update, setUpdate] = useState({ title: '', note: '' });
  const [phase, setPhase] = useState('before');
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState(null);
  const [qrInfo, setQrInfo] = useState(null);
  const [endpoints, setEndpoints] = useState({ publicUrl: '', cloudUrl: '', postDeliveryDays: 3 });
  const [expiryDays, setExpiryDays] = useState(30);
  const [showSetup, setShowSetup] = useState(false);
  const file = useRef(null);
  const actionLockRef = useRef(false);
  const live = !['delivered', 'cancelled'].includes(order.status);
  const hasLink = Boolean(order.has_tracking_link || order.tracking_token);
  const expiresLabel = (() => {
    const raw = qrInfo?.expiresAt || order.tracking_expires_at;
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' });
  })();

  const loadPhotos = useCallback(() => workshopApi.getWorkOrderPhotos(order.id).then(setPhotos).catch(() => setPhotos([])), [order.id]);
  useEffect(() => { loadPhotos(); }, [loadPhotos]);

  async function run(fn, done) {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setWorking(true);
    try { await fn(); if (done) notify?.(done); onChanged?.(); } catch (err) { notify?.(err.message || 'تعذر تنفيذ العملية', 'danger'); } finally { actionLockRef.current = false; setWorking(false); }
  }

  const link = () => workshopApi.createTrackingLink(order.id);
  const copy = () => run(async () => { const { url } = await link(); await navigator.clipboard.writeText(url); }, 'تم نسخ رابط المتابعة');
  const openQr = () => run(async () => {
    const [info, ep] = await Promise.all([link(), workshopApi.getTrackingEndpoints().catch(() => ({ publicUrl: '', cloudUrl: '', postDeliveryDays: 3 }))]);
    setEndpoints({ publicUrl: ep?.publicUrl || '', cloudUrl: ep?.cloudUrl || '', postDeliveryDays: ep?.postDeliveryDays || 3 });
    setQrInfo(info);
  });
  const updateExpiry = (days) => run(async () => {
    const res = await workshopApi.setTrackingExpiry(order.id, days);
    setQrInfo((prev) => (prev ? { ...prev, expiresAt: res?.expiresAt || prev.expiresAt } : prev));
  }, `تم تحديث صلاحية الرابط (${days} يوم)`);
  const saveEndpoints = (e) => {
    e.preventDefault();
    run(async () => {
      const saved = await workshopApi.setTrackingEndpoints(endpoints);
      setEndpoints(saved);
      setQrInfo(await link());
      setShowSetup(false);
    }, 'تم حفظ إعدادات الرابط وتحديث الباركود');
  };
  const copyText = (text, msg) => run(async () => { await navigator.clipboard.writeText(text); }, msg);
  const send = () => run(async () => {
    const { url } = await link();
    openWhatsapp(order.customer_phone, `أهلًا ${order.customer_name}، تقدر تتابع حالة سيارتك وميعاد التسليم والأعطال والتكلفة من هنا: ${url}`);
  });
  const revoke = () => {
    if (window.confirm('إلغاء الرابط الحالي؟ العميل مش هيقدر يفتحه تاني، وأي رابط بعد كده هيكون جديد.')) run(async () => { await workshopApi.revokeTrackingLink(order.id); setQrInfo(null); }, 'تم إلغاء الرابط');
  };
  const showPreview = () => run(async () => setPreview(await workshopApi.previewTracking(order.id)));

  const post = (e) => {
    e.preventDefault();
    if (!update.title.trim()) return;
    const idempotencyKey = makeIdempotencyKey('upd', order.id);
    run(async () => { await workshopApi.addWorkOrderUpdate(order.id, { ...update, idempotencyKey }); setUpdate({ title: '', note: '' }); }, 'وصل التحديث للعميل');
  };
  const addPhoto = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    run(async () => { await workshopApi.addWorkOrderPhoto(order.id, { phase, data: await shrink(f), caption: '' }); await loadPhotos(); }, 'تمت إضافة الصورة');
  };
  const toggle = (line) => run(async () => workshopApi.setWorkOrderLineDone(line.id, !line.done));

  return (
    <section className="wk-card wtc" aria-label="متابعة العميل">
      <header><h2>متابعة العميل</h2><small>صفحة تفتح من موبايله من غير حساب</small></header>
      <div className="wtc-actions">
        <button type="button" className="wk-btn" disabled={working} onClick={openQr}><BarcodeIcon size={16} /> باركود QR</button>
        <button type="button" className="wk-btn" disabled={working} onClick={copy}><LineIcon name="file" size={16} /> نسخ الرابط</button>
        {order.customer_phone && <button type="button" className="wk-btn" disabled={working} onClick={send}><LineIcon name="message" size={16} /> إرسال واتساب</button>}
        <button type="button" className="wk-btn" disabled={working} onClick={showPreview}><LineIcon name="eye" size={16} /> معاينة</button>
        {hasLink && <button type="button" className="wk-btn" disabled={working} onClick={revoke}><LineIcon name="x" size={16} /> إلغاء الرابط</button>}
      </div>
      {hasLink && expiresLabel && (
        <p className="wtc-hint">صلاحية الرابط تنتهي تلقائياً في <strong>{expiresLabel}</strong> (وينتهي بعد التسليم بـ {qrInfo?.postDeliveryDays || endpoints.postDeliveryDays || 3} أيام).</p>
      )}

      {live && order.status === 'in_progress' && order.lines.length > 0 && (
        <div className="wtc-block">
          <b>علّم البنود المنتهية</b>
          {order.lines.map((l) => (
            <label key={l.id} className="wtc-check"><input type="checkbox" checked={!!l.done} disabled={working || busy} onChange={() => toggle(l)} /><span>{l.description}</span></label>
          ))}
        </div>
      )}

      {live && (
        <form className="wtc-block" onSubmit={post}>
          <b>تحديث للعميل</b>
          <input maxLength={80} placeholder="مثال: تم تغيير تيل الفرامل" aria-label="عنوان التحديث" value={update.title} onChange={(e) => setUpdate({ ...update, title: e.target.value })} />
          <input maxLength={200} placeholder="تفصيلة اختيارية" aria-label="تفاصيل التحديث" value={update.note} onChange={(e) => setUpdate({ ...update, note: e.target.value })} />
          <button type="submit" className="wk-btn is-primary" disabled={working || !update.title.trim()}>نشر التحديث</button>
        </form>
      )}

      <div className="wtc-block">
        <b>صور من الورشة</b>
        <div className="wtc-photos">
          {photos.map((p) => (
            <figure key={p.id}>
              <img src={p.src} alt="" />
              <figcaption className={p.phase === 'after' ? 'is-after' : ''}>{p.phase === 'after' ? 'بعد' : 'قبل'}</figcaption>
              <button type="button" aria-label="حذف الصورة" onClick={() => run(async () => { await workshopApi.removeWorkOrderPhoto(p.id); await loadPhotos(); })}><LineIcon name="x" size={12} strokeWidth={3} /></button>
            </figure>
          ))}
        </div>
        <div className="wtc-actions">
          <select value={phase} onChange={(e) => setPhase(e.target.value)} aria-label="نوع الصورة"><option value="before">قبل</option><option value="after">بعد</option></select>
          <button type="button" className="wk-btn" disabled={working || photos.length >= 6} onClick={() => file.current?.click()}><LineIcon name="plus" size={16} /> إضافة صورة</button>
          <input ref={file} type="file" accept="image/*" hidden onChange={addPhoto} />
        </div>
      </div>

      {preview && (
        <MacSheet title="معاينة صفحة العميل" subtitle="هكذا ستظهر على موبايله" onClose={() => setPreview(null)}>
          <iframe className="wtc-frame" title="معاينة صفحة العميل" sandbox="allow-scripts" srcDoc={preview} />
        </MacSheet>
      )}

      {qrInfo && (
        <MacSheet title="باركود متابعة السيارة" subtitle="يمسحه العميل بكاميرا الموبايل لعرض الحالة والتسليم والأعطال والتكلفة" onClose={() => setQrInfo(null)}>
          <div className="wtc-qr-sheet">
            <span className={`wtc-mode-pill is-${qrInfo.mode || 'lan'}`}>
              {qrInfo.mode === 'cloud'
                ? 'سحابي 24/7 — يعمل من أي مكان (HTTPS موثوق)'
                : qrInfo.mode === 'tunnel'
                  ? 'Cloudflare Tunnel — يعمل من أي مكان طول ما الجهاز مفتوح (HTTPS موثوق)'
                  : 'شبكة الورشة (Wi-Fi محلي فقط — مناسب للاستقبال أو التجربة)'}
            </span>
            {qrInfo.qrDataUrl && <img className="wtc-qr-img" src={qrInfo.qrDataUrl} alt={`QR ${order.order_number}`} />}
            <div className="wtc-url-box">
              {qrInfo.cloudUrl && (
                <div className="wtc-url-row">
                  <small>رابط السيرفر السحابي (يعمل من أي مكان 24/7)</small>
                  <div className="wtc-url-line">
                    <code dir="ltr">{qrInfo.cloudUrl}</code>
                    <button type="button" className="wk-btn" onClick={() => copyText(qrInfo.cloudUrl, 'تم نسخ الرابط السحابي')}><LineIcon name="file" size={14} /> نسخ</button>
                  </div>
                </div>
              )}
              {qrInfo.tunnelUrl && (
                <div className="wtc-url-row">
                  <small>رابط Tunnel العام (يعمل من أي مكان)</small>
                  <div className="wtc-url-line">
                    <code dir="ltr">{qrInfo.tunnelUrl}</code>
                    <button type="button" className="wk-btn" onClick={() => copyText(qrInfo.tunnelUrl, 'تم نسخ رابط Tunnel')}><LineIcon name="file" size={14} /> نسخ</button>
                  </div>
                </div>
              )}
              {qrInfo.lanUrl && qrInfo.lanUrl !== qrInfo.localhostUrl && (
                <div className="wtc-url-row">
                  <small>رابط الشبكة المحلية المشفر HTTPS (للموبايل على Wi-Fi الورشة)</small>
                  <div className="wtc-url-line">
                    <code dir="ltr">{qrInfo.lanUrl}</code>
                    <button type="button" className="wk-btn" onClick={() => copyText(qrInfo.lanUrl, 'تم نسخ رابط الشبكة')}><LineIcon name="file" size={14} /> نسخ</button>
                  </div>
                </div>
              )}
              {qrInfo.mode === 'lan' && (
                <p className="wtc-hint">ملاحظة: رابط <code>localhost</code> لا يفتح على موبايل العميل؛ يتم مشاركة IP الشبكة أو رابط Tunnel/سحابي فقط.</p>
              )}
            </div>
            <div className="wtc-actions">
              {qrInfo.qrDataUrl && <a className="wk-btn is-primary" href={qrInfo.qrDataUrl} download={`qr-${order.order_number}.png`}><LineIcon name="download" size={16} /> تحميل الباركود</a>}
              {order.customer_phone && <button type="button" className="wk-btn" onClick={send}><LineIcon name="whatsapp" size={16} /> إرسال واتساب</button>}
              <button type="button" className="wk-btn" disabled={working} onClick={revoke}><LineIcon name="x" size={16} /> إلغاء الرابط</button>
              <button type="button" className="wk-btn" onClick={() => setShowSetup((v) => !v)}>{showSetup ? 'إخفاء الإعدادات' : 'إعداد رابط مجاني عن بُعد'}</button>
            </div>
            <div className="wtc-url-row">
              <small>صلاحية الرابط الحالي {expiresLabel ? `(ينتهي ${expiresLabel})` : ''} · بعد التسليم ينتهي خلال {qrInfo.postDeliveryDays || 3} أيام</small>
              <div className="wtc-actions">
                <select value={expiryDays} onChange={(e) => setExpiryDays(Number(e.target.value))} aria-label="مدة صلاحية الرابط بالأيام">
                  <option value={3}>3 أيام</option>
                  <option value={7}>7 أيام</option>
                  <option value={14}>14 يوم</option>
                  <option value={30}>30 يوم</option>
                </select>
                <button type="button" className="wk-btn" disabled={working} onClick={() => updateExpiry(expiryDays)}>تحديث الصلاحية</button>
              </div>
            </div>
            {showSetup && (
              <form className="wtc-setup" onSubmit={saveEndpoints}>
                <label className="wtc-url-row">
                  <small>رابط Cloudflare Tunnel المجاني (سريع بدون استضافة)</small>
                  <input dir="ltr" type="url" placeholder="https://example.trycloudflare.com" value={endpoints.publicUrl} onChange={(e) => setEndpoints({ ...endpoints, publicUrl: e.target.value })} />
                </label>
                <label className="wtc-url-row">
                  <small>رابط السيرفر السحابي المجاني (Render + Neon أو Cloudflare Worker)</small>
                  <input dir="ltr" type="url" placeholder="https://my-workshop.onrender.com" value={endpoints.cloudUrl} onChange={(e) => setEndpoints({ ...endpoints, cloudUrl: e.target.value })} />
                </label>
                <label className="wtc-url-row">
                  <small>انتهاء الرابط بعد تسليم السيارة (1 إلى 30 يوم)</small>
                  <input dir="ltr" type="number" min={1} max={30} value={endpoints.postDeliveryDays} onChange={(e) => setEndpoints({ ...endpoints, postDeliveryDays: Number(e.target.value) })} />
                </label>
                <button type="submit" className="wk-btn is-primary" disabled={working}>حفظ وتحديث الباركود</button>
              </form>
            )}
          </div>
        </MacSheet>
      )}
    </section>
  );
}
