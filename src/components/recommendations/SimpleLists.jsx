import { ANOMALY_SEVERITY, count, money, variantName } from './format.js';

export function DeadStockList({ dead }) {
  return (
    <>
      <p className="rec-muted">
        رأس مال محبوس: <strong>{money(dead.totalTiedCapital)} ج.م</strong>
        {' · '}تكلفة تخزين سنوية تقديرية: <strong>{money(dead.estimatedHoldingCostPerYear)} ج.م</strong>
      </p>
      {dead.items.length === 0 ? <p className="rec-empty">لا توجد أصناف راكدة.</p> : (
        <ul className="rec-group">
          {dead.items.map((r) => (
            <li key={r.variantId ?? variantName(r)} className="rec-row">
              <div className="rec-row-main">
                <strong>{variantName(r)}</strong>
                <span className="rec-muted">{count(r.stockQuantity)} قطعة · {count(r.daysSinceLastSale)} يوم بدون بيع</span>
              </div>
              <span className="rec-pill rec-pill--info">{r.tierLabel}</span>
              <div className="rec-impact">
                <span>رأس مال محبوس</span>
                <strong>{money(r.tiedCapital)} <small>ج.م</small></strong>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function AnomalyList({ anomalies }) {
  if (!anomalies.anomalies.length) return <p className="rec-empty">لا توجد عمليات غير معتادة.</p>;
  return (
    <ul className="rec-cards">
      {anomalies.anomalies.map((a, idx) => (
        <li key={`${a.title}-${idx}`} className="rec-card">
          <div className="rec-card-title">
            <span className={`rec-pill rec-pill--${a.severity === 'danger' ? 'critical' : a.severity === 'warning' ? 'warning' : 'info'}`}>
              {ANOMALY_SEVERITY[a.severity] || a.severity}
            </span>
            <h3>{a.title}</h3>
          </div>
          <p className="rec-why">{a.description}</p>
        </li>
      ))}
    </ul>
  );
}
