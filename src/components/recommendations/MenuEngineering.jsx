import { count, money } from './format.js';

const QUADS = [
  { key: 'star', name: 'نجوم', axis: 'ربح عالي · مبيعات عالية', pill: 'warning', advice: 'حافظ على جودتهم وخليهم في أول المنيو. متقربش من سعرهم.' },
  { key: 'plowhorse', name: 'أحصنة', axis: 'مبيعات عالية · ربح قليل', pill: 'critical', advice: 'الناس بتحبهم لكن بيكسّبوك قليل. جرّب ترفع السعر شوية أو تقلل التكلفة.', action: 'عدّل السعر' },
  { key: 'puzzle', name: 'ألغاز', axis: 'ربح عالي · مبيعات قليلة', pill: 'info', advice: 'مربحة بس مش بتتشاف. حطها في مكان أبرز وخلي الكاشير يرشّحها.' },
  { key: 'dog', name: 'كلاب', axis: 'ربح قليل · مبيعات قليلة', pill: 'info', advice: 'بتشغل مكان ومخزون من غير عائد. فكّر تشيلها أو غيّر الوصفة.' },
];

// Costed dishes in four groups, with what to do about each group. Red marks the one group that is leaking money.
function MenuEngineering({ menu, onNavigate }) {
  if (!menu.ready) {
    return (
      <p className="rec-empty">
        محتاج على الأقل ٦ أصناف ليها تكلفة (وصفة أو سعر شراء) و٣٠ وحدة مبيعات عشان نصنّف المنيو بشكل يُعتمد عليه.
        {' '}عندك دلوقتي {count(menu.costedItems)} صنف و{count(menu.units)} وحدة مبيعات.
      </p>
    );
  }
  return (
    <>
      <p className="rec-muted">
        كل صنف متصنّف حسب هامشه وعدد مبيعاته. الصنف المطلوب هو اللي بيتباع {count(Math.ceil(menu.popularThreshold))} وحدة أو أكتر،
        ومتوسط الهامش {money(menu.avgMargin)} ج.
      </p>
      <div className="rec-quads">
        {QUADS.map((q) => {
          const items = menu.quadrants[q.key];
          return (
            <section key={q.key} className="rec-card rec-quad" aria-label={q.name}>
              <div className="rec-quad-head">
                <h3>{q.name} <span className="rec-muted">({count(items.length)})</span></h3>
                <span className={`rec-pill rec-pill--${q.pill}`}>{q.axis}</span>
              </div>
              {items.length === 0 ? <p className="rec-muted">مفيش أصناف هنا.</p> : (
                <ul className="rec-quad-list">
                  {items.map((i) => (
                    <li key={i.variantId}>
                      <div>
                        <strong>{i.name}</strong>
                        {i.suggestedPrice != null && i.suggestedPrice > i.price && (
                          <span className="rec-muted"> · السعر المقترح {money(i.suggestedPrice)} ج بدل {money(i.price)}</span>
                        )}
                      </div>
                      <span className="rec-muted">هامش {count(i.marginPct)}٪ · {count(i.units)} وحدة</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="rec-why">{q.advice}</p>
              {q.action && items.length > 0 && onNavigate && (
                <button type="button" className="rec-btn rec-btn--soft" onClick={() => onNavigate('products')}>{q.action}</button>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

export default MenuEngineering;
