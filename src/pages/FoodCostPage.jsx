import { useCallback, useEffect, useState } from 'react';
import * as tablesApi from '../api/tables.js';
import '../styles/food-cost.css';

const PERIODS = [[7, 'آخر 7 أيام'], [30, 'آخر 30 يوم'], [90, 'آخر 90 يوم']];
const STATUS = { ok: ['سليم', 'is-ok'], high: ['تكلفة عالية', 'is-high'], missing_price: ['سعر مكوّن ناقص', 'is-missing'] };
const num = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const dayText = (d) => d.toISOString().slice(0, 10);

function rangeOfDays(days) {
  const end = new Date();
  return { startDate: dayText(new Date(end.getTime() - (days - 1) * 86_400_000)), endDate: dayText(end) };
}

export default function FoodCostPage() {
  const [days, setDays] = useState(30);
  const [filter, setFilter] = useState('all');
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setReport(await tablesApi.getFoodCostReport(rangeOfDays(days)));
      setError('');
    } catch (err) { setError(err.message || 'تعذر تحميل التقرير'); }
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const items = (report?.items || []).filter((i) => filter === 'all' || i.status === filter);
  const s = report?.summary;

  return (
    <div className="fc" dir="rtl">
      <header className="fc-head">
        <div>
          <h1>تكلفة الوجبات وهامش الربح</h1>
          <p>التكلفة من الوصفة بأسعار شراء المكونات النهاردة. المبيعات والربح من الفواتير في الفترة.</p>
        </div>
        <div className="fc-tabs" role="group" aria-label="الفترة">
          {PERIODS.map(([d, label]) => (
            <button key={d} type="button" className={`fc-tab${days === d ? ' is-on' : ''}`} aria-pressed={days === d} onClick={() => setDays(d)}>{label}</button>
          ))}
        </div>
      </header>

      {error && <p className="fc-error" role="alert">{error}</p>}

      {s && (
        <section className="fc-kpis" aria-label="الملخص">
          <article><span>المبيعات</span><b>{num(s.revenue)}</b></article>
          <article><span>تكلفة المكونات</span><b>{num(s.cost)}</b></article>
          <article><span>الربح</span><b>{num(s.profit)}</b></article>
          <article><span>نسبة التكلفة</span><b>{s.foodCostPct == null ? '—' : `${num(s.foodCostPct)}%`}</b></article>
        </section>
      )}

      {s && s.missingPrice > 0 && (
        <p className="fc-warn">{s.missingPrice} وجبة فيها مكوّن من غير سعر شراء، فتكلفتها مش محسوبة وبتتحسب برا الملخص. سجّل سعر شراء المكونات.</p>
      )}

      {report && (
        <>
          <div className="fc-tabs" role="group" aria-label="التصفية">
            {[['all', `الكل (${report.items.length})`], ['high', `تكلفة عالية (${s.highFoodCost})`], ['missing_price', `سعر ناقص (${s.missingPrice})`]].map(([key, label]) => (
              <button key={key} type="button" className={`fc-tab${filter === key ? ' is-on' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>
            ))}
          </div>

          {items.length === 0 ? (
            <p className="fc-empty">{report.items.length === 0 ? 'مفيش وجبات ليها وصفة لسه. أضف وصفات من شاشة الأصناف.' : 'مفيش وجبات في التصفية دي.'}</p>
          ) : (
            <div className="fc-scroll">
              <table className="fc-table">
                <thead>
                  <tr><th>الوجبة</th><th>السعر</th><th>التكلفة</th><th>الهامش</th><th>نسبة التكلفة</th><th>اتباع</th><th>الربح</th><th>الحالة</th></tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const [label, tone] = STATUS[item.status];
                    return (
                      <tr key={item.variantId}>
                        <th scope="row">{item.name}</th>
                        <td>{num(item.price)}</td>
                        <td>{item.hasMissingPrice ? '—' : num(item.cost)}</td>
                        <td>{item.hasMissingPrice ? '—' : num(item.margin)}</td>
                        <td>{item.hasMissingPrice || item.foodCostPct == null ? '—' : `${num(item.foodCostPct)}%`}</td>
                        <td>{num(item.unitsSold)}</td>
                        <td>{item.hasMissingPrice ? '—' : num(item.profit)}</td>
                        <td><span className={`fc-pill ${tone}`}>{label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {report.noRecipe.length > 0 && (
            <section className="fc-norecipe">
              <h2>اتباعت من غير وصفة</h2>
              <p>تكلفتها مش معروفة، فمش داخلة في الأرقام اللي فوق.</p>
              <ul>{report.noRecipe.map((r) => <li key={r.variantId}>{r.name} <small>({num(r.unitsSold)} اتباع)</small></li>)}</ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
