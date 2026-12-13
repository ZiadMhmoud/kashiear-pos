import { useCallback, useEffect, useMemo, useState } from 'react';
import * as tablesApi from '../api/tables.js';
import * as productsApi from '../api/products.js';
import '../styles/waste.css';

const PERIODS = [[7, 'آخر 7 أيام'], [30, 'آخر 30 يوم'], [90, 'آخر 90 يوم']];
const num = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });
const dayText = (d) => d.toISOString().slice(0, 10);
const EMPTY = { variantId: '', quantity: '1', reason: 'spoiled', notes: '' };
// Reason colours for the split bar: lightness differs, not just hue (white one gets an outline in CSS).
const SEG = ['#F97316', '#FDBA74', '#FFFFFF', '#B8A48F', '#6F5D4D'];

const Icon = ({ d, children }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d ? <path d={d} /> : children}</svg>
);

function rangeOfDays(days) {
  const end = new Date();
  return { startDate: dayText(new Date(end.getTime() - (days - 1) * 86_400_000)), endDate: dayText(end) };
}

export default function WastePage() {
  const [reasons, setReasons] = useState([]);
  const [variants, setVariants] = useState([]);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [days, setDays] = useState(30);
  const [report, setReport] = useState(null);
  const [reportDenied, setReportDenied] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const loadReport = useCallback(async () => {
    try {
      setReport(await tablesApi.getWasteReport(rangeOfDays(days)));
      setReportDenied(false);
    } catch { setReport(null); setReportDenied(true); } // the report is the owner's: others only log waste
  }, [days]);
  useEffect(() => { loadReport(); }, [loadReport]);

  useEffect(() => {
    tablesApi.getWasteReasons().then((list) => setReasons(Array.isArray(list) ? list : [])).catch(() => setReasons([]));
    productsApi.getAllProductsWithVariants().then((list) => setVariants((Array.isArray(list) ? list : []).flatMap((p) => (p.variants || []).map((v) => ({
      id: v.id, name: [p.name, v.name || v.variant_name || v.size].filter(Boolean).join(' - '),
    }))))).catch(() => setVariants([]));
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? variants.filter((v) => v.name.toLowerCase().includes(q)) : variants;
  }, [variants, query]);

  const setField = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const bump = (d) => setField('quantity', String(Math.max(0, Math.round(((Number(form.quantity) || 0) + d) * 1000) / 1000)));

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    if (!form.variantId) { setError('اختار الصنف الأول.'); setNotice(''); return; }
    setBusy(true);
    try {
      const out = await tablesApi.recordWaste({ variantId: Number(form.variantId), quantity: Number(form.quantity), reason: form.reason, notes: form.notes });
      setNotice(`اتسجل الهالك (تكلفته ${num(out?.cost)} ج.م)`);
      setError('');
      setForm({ ...EMPTY, reason: form.reason });
      await loadReport();
    } catch (err) { setError(err.message || 'تعذر تسجيل الهالك'); setNotice(''); } finally { setBusy(false); }
  }

  const s = report?.summary;
  const reasonTotal = (report?.byReason || []).reduce((sum, r) => sum + r.cost, 0) || 1;
  const maxItem = Math.max(1, ...(report?.byItem || []).map((i) => i.cost));

  return (
    <div className="wst" dir="rtl">
      <header className="wst-head">
        <div>
          <h1>الهالك</h1>
          <p>سجّل أي أكل اتحدف مع السبب. المكونات بتتخصم من المخزون، والوجبة بتخصم مكوناتها زي البيع.</p>
        </div>
        {report && (
          <div className="wst-tabs" role="group" aria-label="الفترة">
            {PERIODS.map(([d, label]) => (
              <button key={d} type="button" className={`wst-tab${days === d ? ' is-on' : ''}`} aria-pressed={days === d} onClick={() => setDays(d)}>{label}</button>
            ))}
          </div>
        )}
      </header>

      <div className="wst-main">
        <form className="wst-form" onSubmit={submit}>
          <h2>تسجيل هالك جديد</h2>

          <div className="wst-group">
            <label htmlFor="wst-q">الصنف</label>
            <div className="wst-search">
              <Icon><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></Icon>
              <input id="wst-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث باسم الصنف" />
            </div>
            <div className="wst-items" role="group" aria-label="الأصناف">
              {shown.map((v) => (
                <button key={v.id} type="button" className="wst-item" aria-pressed={String(v.id) === String(form.variantId)} onClick={() => setField('variantId', String(v.id))}>
                  <i aria-hidden="true" />
                  <span>{v.name}</span>
                </button>
              ))}
              {shown.length === 0 && <p className="wst-hint">{variants.length ? 'مفيش صنف بالاسم ده.' : 'مفيش أصناف متسجلة.'}</p>}
            </div>
          </div>

          <div className="wst-group">
            <label htmlFor="wst-qty">الكمية</label>
            <div className="wst-stepper">
              <button type="button" className="wst-step" onClick={() => bump(-1)} aria-label="تقليل الكمية"><Icon d="M5 12h14" /></button>
              <input id="wst-qty" required type="number" min="0.001" step="any" inputMode="decimal" value={form.quantity} onChange={(e) => setField('quantity', e.target.value)} />
              <button type="button" className="wst-step" onClick={() => bump(1)} aria-label="زيادة الكمية"><Icon d="M12 5v14M5 12h14" /></button>
            </div>
          </div>

          <div className="wst-group">
            <span className="wst-label">السبب</span>
            <div className="wst-chips" role="group" aria-label="السبب">
              {reasons.map((r) => (
                <button key={r.key} type="button" className="wst-chip" aria-pressed={form.reason === r.key} onClick={() => setField('reason', r.key)}>{r.label}</button>
              ))}
            </div>
          </div>

          <div className="wst-group">
            <label htmlFor="wst-notes">ملاحظات</label>
            <input id="wst-notes" className="wst-input" maxLength={200} value={form.notes} onChange={(e) => setField('notes', e.target.value)} placeholder={form.reason === 'other' ? 'مطلوب مع «أخرى»' : 'اختياري'} />
          </div>

          {error && <p className="wst-error" role="alert">{error}</p>}
          {notice && <p className="wst-ok" role="status">{notice}</p>}
          <button type="submit" className="wst-btn is-primary" disabled={busy}>{busy ? '...' : 'سجّل الهالك'}</button>
        </form>

        <div className="wst-report">
          {reportDenied && <p className="wst-note">تقرير الهالك والتكلفة بيظهر للمالك بس.</p>}
          {report && (
            <div className="wst-fade" key={days}>
              <section className="wst-hero" aria-label="الملخص">
                <div className="wst-hero__top">
                  <div>
                    <span>تكلفة الهالك</span>
                    <b>{num(s.cost)}<small>ج.م</small></b>
                  </div>
                  <dl>
                    <div><dt>نسبته من المبيعات</dt><dd>{s.pctOfSales == null ? '—' : `${num(s.pctOfSales)}%`}</dd></div>
                    <div><dt>عدد التسجيلات</dt><dd>{num(s.entries)}</dd></div>
                  </dl>
                </div>
                {report.byReason.length > 0 && (
                  <>
                    <div className="wst-split" role="img" aria-label="توزيع التكلفة حسب السبب">
                      {report.byReason.map((r, i) => <i key={r.reason} className={i % SEG.length === 2 ? 'is-light' : ''} style={{ flex: `${Math.max(r.cost, reasonTotal * 0.03)} 1 0`, background: SEG[i % SEG.length] }} />)}
                    </div>
                    <ul className="wst-legend">
                      {report.byReason.map((r, i) => (
                        <li key={r.reason}><i className={i % SEG.length === 2 ? 'is-light' : ''} style={{ background: SEG[i % SEG.length] }} /><span>{r.label}</span><b>{num(r.cost)}</b></li>
                      ))}
                    </ul>
                  </>
                )}
              </section>

              {report.entries.length === 0 ? (
                <p className="wst-empty">مفيش هالك متسجل في الفترة دي.</p>
              ) : (
                <div className="wst-cols">
                  <section className="wst-card">
                    <h2>أكتر الأصناف هالكاً</h2>
                    <ul>
                      {report.byItem.map((i, idx) => (
                        <li key={i.variantId}>
                          <em>{idx + 1}</em>
                          <span><b>{i.name}</b><small>{num(i.quantity)} وحدة</small></span>
                          <b className="wst-cost">{num(i.cost)} <small>ج.م</small></b>
                          <i style={{ '--w': `${Math.max(4, (i.cost / maxItem) * 100)}%` }} />
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section className="wst-card">
                    <h2>آخر التسجيلات</h2>
                    <ul className="wst-log">
                      {report.entries.map((e) => (
                        <li key={e.id}>
                          <span>
                            <b>{num(e.quantity)} × {e.name}</b>
                            <small><mark>{e.reasonLabel}</mark>{e.notes ? `${e.notes} · ` : ''}{e.userName || '—'} · <bdi>{e.createdAt}</bdi></small>
                          </span>
                          <b className="wst-cost">{num(e.cost)} <small>ج.م</small></b>
                        </li>
                      ))}
                    </ul>
                  </section>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
