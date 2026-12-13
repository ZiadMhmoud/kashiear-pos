import { useCallback, useEffect, useState } from 'react';
import * as tablesApi from '../api/tables.js';
import MacSheet from '../components/workshop/MacSheet.jsx';
import { openWhatsapp } from '../utils/whatsapp.js';
import '../styles/reservations.css';

const pad = (n) => String(n).padStart(2, '0');
const dayText = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const roundedNow = () => { const d = new Date(Date.now() + 30 * 60_000); d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0); return d; };
const hoursOf = (r) => { const [h, m] = r.reserved_at.slice(11, 16).split(':').map(Number); return h + m / 60; };
const fmt = (h) => `${pad(Math.floor(h) % 24)}:${pad(Math.round((h % 1) * 60))}`;
const STATUS = {
  booked: ['في الانتظار', 'is-booked'], seated: ['جالسين', 'is-seated'], completed: ['انتهى', 'is-done'],
  cancelled: ['ملغي', 'is-off'], no_show: ['لم يحضر', 'is-off'],
};
const ON_TIMELINE = ['booked', 'seated', 'completed'];
const Icon = ({ d }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const EMPTY = { guest_name: '', phone: '', party_size: '2', time: '', table_id: '', duration_min: '90', notes: '' };

export default function ReservationsPage() {
  const [day, setDay] = useState(() => dayText(new Date()));
  const [items, setItems] = useState([]);
  const [tables, setTables] = useState([]);
  const [form, setForm] = useState(null); // null | { id?, ...fields }
  const [selId, setSelId] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await tablesApi.getReservations(day));
      setError('');
    } catch (err) { setError(err.message || 'تعذر تحميل الحجوزات'); }
  }, [day]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { tablesApi.getTables().then((t) => setTables(Array.isArray(t) ? t : [])).catch(() => setTables([])); }, []);

  async function run(fn) {
    if (busy) return null;
    setBusy(true);
    try { const out = await fn(); setError(''); await load(); return out; } catch (err) { setError(err.message || 'تعذر تنفيذ العملية'); return null; } finally { setBusy(false); }
  }

  const shiftDay = (n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); setDay(dayText(d)); };
  const openNew = () => setForm({ ...EMPTY, time: `${pad(roundedNow().getHours())}:${pad(roundedNow().getMinutes())}` });
  const openEdit = (r) => setForm({
    id: r.id, guest_name: r.guest_name, phone: r.phone || '', party_size: String(r.party_size), time: r.reserved_at.slice(11),
    table_id: r.table_id ? String(r.table_id) : '', duration_min: String(r.duration_min), notes: r.notes || '',
  });

  async function save(e) {
    e.preventDefault();
    const data = {
      guest_name: form.guest_name, phone: form.phone, party_size: Number(form.party_size), reserved_at: `${day} ${form.time}`,
      table_id: form.table_id ? Number(form.table_id) : null, duration_min: Number(form.duration_min), notes: form.notes,
    };
    const out = await run(() => (form.id ? tablesApi.updateReservation(form.id, data) : tablesApi.createReservation(data)));
    if (out) setForm(null);
  }

  const seat = (r) => run(async () => {
    const chosen = r.table_id || (tables.find((t) => !t.tab_id)?.id);
    const out = await tablesApi.seatReservation(r.id, chosen);
    return out;
  });
  const setStatus = (r, status) => run(() => tablesApi.setReservationStatus(r.id, status));
  const remind = (r) => openWhatsapp(r.phone, `أهلًا ${r.guest_name}، تأكيد حجزك اليوم الساعة ${r.reserved_at.slice(11)} (${r.party_size} أفراد). في انتظارك!`);

  const live = items.filter((r) => ['booked', 'seated'].includes(r.status));
  const guests = live.reduce((sum, r) => sum + r.party_size, 0);
  const field = (key) => ({ value: form[key], onChange: (e) => setForm({ ...form, [key]: e.target.value }) });

  const isToday = day === dayText(new Date());
  const nowH = isToday ? new Date().getHours() + new Date().getMinutes() / 60 : null;
  const waiting = items.filter((r) => r.status === 'booked').sort((a, b) => hoursOf(a) - hoursOf(b));
  const sel = items.find((r) => r.id === selId) || null;
  const isLate = (r) => nowH != null && r.status === 'booked' && hoursOf(r) < nowH;

  // Timeline range: 12:00-24:00 by default, widened when a booking falls outside it.
  const onLine = items.filter((r) => ON_TIMELINE.includes(r.status));
  const startH = Math.min(12, ...onLine.map((r) => Math.floor(hoursOf(r))));
  const endH = Math.min(24, Math.max(24, ...onLine.map((r) => Math.ceil(hoursOf(r) + r.duration_min / 60))));
  const hrs = endH - startH;
  const lanes = [...tables.map((t) => ({ id: t.id, name: t.name })), { id: null, name: 'بدون طاولة' }]
    .map((lane) => ({ ...lane, list: onLine.filter((r) => (r.table_id || null) === lane.id) }))
    .filter((lane) => lane.id !== null || lane.list.length);
  const ink = (n) => n.toLocaleString('ar-EG');

  return (
    <div className="resv" dir="rtl">
      <header className="resv-head">
        <div className="resv-title">
          <h1>حجز الطاولات</h1>
          <p>{new Date(`${day}T12:00:00`).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' })}{isToday ? ' · اليوم' : ''}</p>
        </div>
        <div className="resv-nav" role="group" aria-label="اليوم">
          <button type="button" className="resv-btn resv-btn--icon" onClick={() => shiftDay(-1)} aria-label="اليوم السابق"><Icon d="M9 6l6 6-6 6" /></button>
          <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="التاريخ" />
          <button type="button" className="resv-btn resv-btn--icon" onClick={() => shiftDay(1)} aria-label="اليوم التالي"><Icon d="M15 6l-6 6 6 6" /></button>
          <button type="button" className="resv-btn" disabled={isToday} onClick={() => setDay(dayText(new Date()))}>اليوم</button>
        </div>
        <button type="button" className="resv-btn is-primary" onClick={openNew}><Icon d="M12 5v14M5 12h14" />حجز جديد</button>
      </header>

      <section className="resv-stats" aria-label="ملخص اليوم">
        <div><b>{ink(live.length)}</b><span>حجز نشط</span></div>
        <div><b>{ink(guests)}</b><span>فرد متوقع</span></div>
        <div className="is-seat"><b>{ink(items.filter((r) => r.status === 'seated').length)}</b><span>جالسين الآن</span></div>
        <div className="is-wait"><b>{ink(waiting.length)}</b><span>في الانتظار</span></div>
      </section>

      {error && <p className="resv-error" role="alert">{error}</p>}

      <div className="resv-main">
        <section className="resv-board" aria-label="جدول الطاولات">
          <div className="resv-board__top">
            <h2>جدول الطاولات</h2>
            <div className="resv-legend">
              <span><i className="is-booked" />في الانتظار</span>
              <span><i className="is-seated" />جالسين</span>
              <span><i className="is-done" />منتهي</span>
              {nowH != null && <span><i className="is-now" />الآن {fmt(nowH)}</span>}
            </div>
          </div>
          <div className="resv-scroll">
            <div className="resv-grid" style={{ '--hrs': hrs, '--cols': hrs * 2 }}>
              <div className="resv-labels">
                <div className="resv-hours-spacer" />
                {lanes.map((lane) => <div key={lane.id ?? 'none'} className="resv-lane-name"><b>{lane.name}</b></div>)}
              </div>
              <div className="resv-lanes">
                <div className="resv-hours">
                  {Array.from({ length: hrs }, (_, i) => <span key={i}>{pad(startH + i)}:00</span>)}
                </div>
                {lanes.map((lane) => (
                  <div key={lane.id ?? 'none'} className="resv-lane">
                    {lane.list.map((r) => {
                      const s = hoursOf(r);
                      const col = Math.max(1, Math.round((s - startH) * 2) + 1);
                      const span = Math.min(Math.max(2, Math.round(r.duration_min / 30)), hrs * 2 - col + 1);
                      const [, tone] = STATUS[r.status];
                      return (
                        <button key={r.id} type="button" className={`resv-block ${tone}${r.id === selId ? ' is-picked' : ''}`}
                          style={{ gridColumn: `${col} / span ${span}` }} title={`${r.guest_name} — ${fmt(s)} إلى ${fmt(s + r.duration_min / 60)}`}
                          onClick={() => setSelId(r.id)}>
                          <span>{r.guest_name}</span>
                          <span>{ink(r.party_size)} · {fmt(s)}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
                {nowH != null && nowH >= startH && nowH <= endH && (
                  <div className="resv-now" style={{ insetInlineStart: `${((nowH - startH) / hrs) * 100}%` }}><i /></div>
                )}
                {items.length === 0 && (
                  <div className="resv-empty">
                    <b>مفيش حجوزات في اليوم ده</b>
                    <button type="button" className="resv-btn is-primary" onClick={openNew}><Icon d="M12 5v14M5 12h14" />أضف أول حجز</button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        <aside className="resv-side">
          <section className="resv-detail" aria-label="الحجز المختار">
            {sel ? (() => {
              const [label, tone] = STATUS[sel.status] || [sel.status, ''];
              const s = hoursOf(sel);
              return (
                <>
                  <div className="resv-detail__top">
                    <span className={`resv-pill ${tone}`}>{label}</span>
                    {isLate(sel) && <span className="resv-late">متأخر {ink(Math.round((nowH - s) * 60))} د</span>}
                  </div>
                  <div className="resv-detail__time"><bdi>{fmt(s)} – {fmt(s + sel.duration_min / 60)}</bdi></div>
                  <div className="resv-detail__name">{sel.guest_name}</div>
                  <dl>
                    <dt>الأفراد</dt><dd>{ink(sel.party_size)} أفراد</dd>
                    <dt>الطاولة</dt><dd>{sel.table_name || 'بدون طاولة'}</dd>
                    <dt>المدة</dt><dd>{ink(sel.duration_min)} دقيقة</dd>
                    {sel.phone && <><dt>الموبايل</dt><dd><bdi>{sel.phone}</bdi></dd></>}
                    {sel.notes && <><dt>ملاحظات</dt><dd>{sel.notes}</dd></>}
                  </dl>
                  {sel.status === 'booked' && (
                    <div className="resv-actions">
                      <button type="button" className="resv-btn is-primary" disabled={busy} onClick={() => seat(sel)}>جلسوا</button>
                      {sel.phone && <button type="button" className="resv-btn" onClick={() => remind(sel)}>واتساب</button>}
                      <button type="button" className="resv-btn" disabled={busy} onClick={() => openEdit(sel)}>تعديل</button>
                      <button type="button" className="resv-btn" disabled={busy} onClick={() => setStatus(sel, 'no_show')}>لم يحضر</button>
                      <button type="button" className="resv-btn is-danger" disabled={busy} onClick={() => setStatus(sel, 'cancelled')}>إلغاء</button>
                    </div>
                  )}
                  {sel.status === 'seated' && (
                    <div className="resv-actions">
                      <button type="button" className="resv-btn is-primary" disabled={busy} onClick={() => setStatus(sel, 'completed')}>انتهى</button>
                    </div>
                  )}
                </>
              );
            })() : <p className="resv-hint">اختار حجز من الجدول أو من قائمة الانتظار.</p>}
          </section>

          <section className="resv-queue" aria-label="قائمة الانتظار">
            <h2>في الانتظار</h2>
            {waiting.length === 0 && <p className="resv-hint">مفيش حد في الانتظار.</p>}
            {waiting.map((r) => (
              <button key={r.id} type="button" className={`resv-qrow${r.id === selId ? ' is-picked' : ''}`} onClick={() => setSelId(r.id)}>
                <time>{fmt(hoursOf(r))}</time>
                <span><b>{r.guest_name}</b><small>{ink(r.party_size)} أفراد · {r.table_name || 'بدون طاولة'}</small></span>
                {isLate(r) && <em>متأخر</em>}
              </button>
            ))}
          </section>
        </aside>
      </div>

      {form && (
        <MacSheet title={form.id ? 'تعديل الحجز' : 'حجز جديد'} subtitle={day} onClose={() => setForm(null)}>
          <form className="wk-form" onSubmit={save}>
            <label className="wk-field"><span>اسم صاحب الحجز</span><input required maxLength={80} autoFocus {...field('guest_name')} /></label>
            <label className="wk-field"><span>الموبايل</span><input dir="ltr" inputMode="tel" maxLength={20} {...field('phone')} /></label>
            <div className="resv-row">
              <label className="wk-field"><span>عدد الأفراد</span><input type="number" min="1" max="100" required {...field('party_size')} /></label>
              <label className="wk-field"><span>الساعة</span><input type="time" step="900" required {...field('time')} /></label>
              <label className="wk-field"><span>المدة (دقيقة)</span><input type="number" min="15" max="480" step="15" {...field('duration_min')} /></label>
            </div>
            <label className="wk-field"><span>الطاولة</span>
              <select {...field('table_id')}>
                <option value="">تتحدد عند الوصول</option>
                {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            <label className="wk-field"><span>ملاحظات</span><input maxLength={200} placeholder="مثال: عيد ميلاد، كرسي أطفال" {...field('notes')} /></label>
            {error && <p className="wk-error" role="alert">{error}</p>}
            <footer>
              <button type="button" className="wk-btn" onClick={() => setForm(null)}>إلغاء</button>
              <button type="submit" className="wk-btn is-primary" disabled={busy}>{busy ? '...' : 'حفظ'}</button>
            </footer>
          </form>
        </MacSheet>
      )}
    </div>
  );
}
