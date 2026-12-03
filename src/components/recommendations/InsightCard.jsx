import { count, money, SEVERITY_LABEL } from './format.js';

const ICONS = {
  critical: <path d="M12 3 2.5 20h19L12 3zM12 10v4M12 17.2v.1" />,
  warning: <path d="M3 17l6-6 4 4 8-8M15 7h6v6" />,
  info: <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" />,
};

// One recommendation. Red is reserved for the urgent card; every other card stays peach.
function InsightCard({ insight: i, busy, confirming, onAct, onCancel, onSnooze, onDismiss }) {
  const pct = Math.round(i.confidence * 100);
  const makesOrder = i.action?.kind === 'createPurchase';
  const actionLabel = makesOrder && confirming ? 'تأكيد إنشاء أمر الشراء' : i.action?.label;

  return (
    <li className={`rec-card rec-card--${i.severity}`}>
      <div className="rec-card-top">
        <span className={`rec-icon rec-icon--${i.severity}`} aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{ICONS[i.severity]}</svg>
        </span>
        <div className="rec-card-title">
          <span className={`rec-pill rec-pill--${i.severity}`}>{SEVERITY_LABEL[i.severity]}</span>
          <h3>{i.title}</h3>
        </div>
        <div className="rec-impact">
          <span>الأثر التقديري</span>
          <strong className={i.severity === 'critical' ? 'rec-impact--critical' : ''}>{money(i.impactEGP)} <small>ج.م</small></strong>
        </div>
      </div>

      <p className="rec-why">{i.why}</p>

      <div className="rec-confidence">
        <span className="rec-meter" role="presentation"><i style={{ width: `${pct}%` }} /></span>
        <span className="rec-muted">الثقة {count(pct)}٪</span>
        {i.confidence < 0.7 && <span className="rec-chip">بيانات قليلة، راجعها بنفسك</span>}
      </div>

      <div className="rec-card-actions">
        {i.action && (
          <button type="button" className={`rec-btn ${i.severity === 'critical' ? 'rec-btn--danger' : 'rec-btn--primary'}`} onClick={() => onAct(i)} disabled={busy}>
            {busy ? 'جارٍ التنفيذ...' : actionLabel}
          </button>
        )}
        {confirming && <button type="button" className="rec-btn rec-btn--soft" onClick={onCancel} disabled={busy}>إلغاء</button>}
        <button type="button" className="rec-btn rec-btn--soft" onClick={() => onSnooze(i)} disabled={busy}>أجّل ٧ أيام</button>
        <button type="button" className="rec-btn rec-btn--ghost" onClick={() => onDismiss(i)} disabled={busy}>تجاهل</button>
      </div>
    </li>
  );
}

export default InsightCard;
