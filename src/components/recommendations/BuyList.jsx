import { count, money, URGENCY, variantName } from './format.js';

// Reorder suggestions as a grouped list. Ticked rows go into one purchase draft per supplier.
function BuyList({ reorder, unchecked, onToggle, onSubmit, onCancel, confirming, busy }) {
  const rows = reorder.suggestions.filter((s) => s.variantId && s.suggestedQuantity > 0);
  if (!rows.length) return <p className="rec-empty">لا توجد أصناف تحتاج إعادة طلب الآن.</p>;

  const chosen = rows.filter((s) => !unchecked.has(s.variantId));
  const chosenCost = chosen.reduce((sum, s) => sum + (Number(s.estimatedCost) || 0), 0);
  const suppliers = new Set(chosen.map((s) => s.supplierId || 0)).size;

  return (
    <>
      <p className="rec-muted">ميزانية الشراء التقديرية: <strong>{money(reorder.totalEstimatedBudget)} ج.م</strong></p>
      <ul className="rec-group">
        {rows.map((s) => (
          <li key={s.variantId} className="rec-row">
            <input
              type="checkbox"
              className="rec-check"
              checked={!unchecked.has(s.variantId)}
              onChange={() => onToggle(s.variantId)}
              aria-label={variantName(s)}
            />
            <div className="rec-row-main">
              <strong>{variantName(s)}</strong>
              <span className="rec-muted">{s.supplierName} · متاح {count(s.currentStock)} · بيتباع {count(s.avgDailySales)} يوميًا</span>
            </div>
            {s.priceChange && Math.abs(s.priceChange.changePct) >= 1 && (
              <span className={`rec-chip${s.priceChange.changePct > 0 ? ' rec-chip--rise' : ''}`}>
                {s.priceChange.changePct > 0 ? '↑' : '↓'} {count(Math.abs(s.priceChange.changePct))}٪ عن آخر شراء
              </span>
            )}
            <span className={`rec-pill rec-pill--${s.urgency === 'critical' ? 'critical' : 'warning'}`}>
              {URGENCY[s.urgency] || s.urgency}{s.daysRemaining != null ? ` · يكفي ${count(s.daysRemaining)} يوم` : ''}
            </span>
            <span className="rec-row-qty">{count(s.suggestedQuantity)}</span>
            <strong className="rec-row-cost">{money(s.estimatedCost)} ج.م</strong>
          </li>
        ))}
      </ul>
      <div className="rec-order-bar">
        <div>
          <strong>{chosen.length ? 'أمر الشراء جاهز' : 'اختار صنف على الأقل'}</strong>
          <span className="rec-muted">{count(chosen.length)} أصناف · {count(suppliers)} موردين · {money(chosenCost)} ج.م</span>
        </div>
        <div className="rec-card-actions">
          {confirming && <button type="button" className="rec-btn rec-btn--soft" onClick={onCancel} disabled={busy}>إلغاء</button>}
          <button type="button" className="rec-btn rec-btn--primary" onClick={onSubmit} disabled={busy || !chosen.length}>
            {busy ? 'جارٍ الإنشاء...' : confirming ? 'تأكيد إنشاء أوامر الشراء' : 'اعمل أوامر الشراء'}
          </button>
        </div>
      </div>
    </>
  );
}

export default BuyList;
