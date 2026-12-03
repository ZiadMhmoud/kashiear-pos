import { count, money } from './format.js';

const PART_LABEL = { waste: 'انخفاض الهالك', stockout: 'نفاد اتجنّب' };
const SEGMENTS = [
  { key: 'critical', label: 'عاجل' },
  { key: 'warning', label: 'مهم' },
  { key: 'info', label: 'فرصة' },
];

// Two cards: what the system saved this month (an estimate, so it says so) and how much money is still at stake.
function ImpactBand({ savings, insights = [] }) {
  const bySeverity = { critical: 0, warning: 0, info: 0 };
  let total = 0;
  let confidence = 0;
  for (const i of insights) {
    bySeverity[i.severity] += i.impactEGP;
    total += i.impactEGP;
    confidence += i.confidence;
  }
  const avgConfidence = insights.length ? Math.round((confidence / insights.length) * 100) : null;
  const hasSavings = Boolean(savings && savings.total > 0);
  const change = savings?.changePct;

  return (
    <section className="rec-band" aria-label="ملخص الأثر">
      <div className="rec-hero">
        <span className="rec-hero-label">وفّره النظام لك الشهر ده</span>
        {hasSavings ? (
          <>
            <div className="rec-hero-row">
              <span className="rec-hero-figure">{money(savings.total)}</span>
              <span className="rec-unit">ج.م</span>
              {change != null && (
                <span className="rec-chip rec-chip--glass">{change >= 0 ? '↑' : '↓'} {count(Math.abs(change))}٪ عن الشهر اللي فات</span>
              )}
            </div>
            <ul className="rec-parts">
              {savings.parts.map((p) => (
                <li key={p.key}><span>{PART_LABEL[p.key] || p.key}</span><strong>{money(p.value)} <small>ج.م</small></strong></li>
              ))}
            </ul>
            <p className="rec-footnote">تقدير مبني على أوامر الشراء اللي نفّذتها وعلى متوسط هالكك في آخر ٣ شهور.</p>
          </>
        ) : (
          <p className="rec-hero-empty">لسه مفيش وفر متسجّل الشهر ده. أول ما تنفّذ توصية بنحسبه هنا بالجنيه.</p>
        )}
      </div>

      <div className="rec-stake">
        <span className="rec-hero-label">على المحك دلوقتي</span>
        <div className="rec-hero-row">
          <span className="rec-stake-figure">{money(total)}</span>
          <span className="rec-unit">ج.م</span>
        </div>
        <span className="rec-muted">
          {count(insights.length)} بنود محتاجة قرار{avgConfidence != null ? ` · الثقة المتوسطة ${count(avgConfidence)}٪` : ''}
        </span>
        {total > 0 && (
          <>
            <div className="rec-stack" role="img" aria-label="توزيع القيمة حسب الأولوية">
              {SEGMENTS.filter((s) => bySeverity[s.key] > 0).map((s) => (
                <i key={s.key} className={`rec-stack-seg rec-stack-seg--${s.key}`} style={{ flexGrow: bySeverity[s.key] }} />
              ))}
            </div>
            <ul className="rec-legend">
              {SEGMENTS.filter((s) => bySeverity[s.key] > 0).map((s) => (
                <li key={s.key}><i className={`rec-dot rec-dot--${s.key}`} />{s.label} {money(bySeverity[s.key])}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

export default ImpactBand;
