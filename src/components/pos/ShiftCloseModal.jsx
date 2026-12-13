import { useState, useMemo, useEffect } from 'react';

const DENOMS = [200, 100, 50, 20, 10, 5, 1, 0.5];
const EMPTY = { 200: '', 100: '', 50: '', 20: '', 10: '', 5: '', 1: '', 0.5: '' };
const denomLabel = (d) => (d < 1 ? `${d * 100} قرش` : `${d} ج.م`);

function ShiftCloseModal({
  isOpen,
  onClose,
  onCloseShift,
}) {
  const [actualCash, setActualCash] = useState('');
  const [useBreakdown, setUseBreakdown] = useState(true);
  const [cashBreakdown, setCashBreakdown] = useState(EMPTY);
  const [closeNotes, setCloseNotes] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      const timeoutId = setTimeout(() => {
        setActualCash('');
        setUseBreakdown(true);
        setCashBreakdown(EMPTY);
        setCloseNotes('');
        setError('');
      }, 0);
      return () => clearTimeout(timeoutId);
    }
  }, [isOpen]);

  const calculatedTotal = useMemo(() => {
    return DENOMS.reduce((sum, denom) => sum + denom * Number(cashBreakdown[denom] || 0), 0);
  }, [cashBreakdown]);

  const hasAmount = useBreakdown ? calculatedTotal > 0 : actualCash !== '';
  const bump = (d, delta) => setCashBreakdown((prev) => ({
    ...prev,
    [d]: String(Math.max(0, Number(prev[d] || 0) + delta)),
  }));

  if (!isOpen) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');

    const actual = useBreakdown ? calculatedTotal : Number(actualCash);
    if (isNaN(actual) || actual < 0) {
      setError('الرجاء إدخال المبلغ الفعلي الموجود في الدرج');
      return;
    }

    setLoading(true);
    try {
      await onCloseShift({
        actualCash: actual,
        cashBreakdown: useBreakdown ? cashBreakdown : null,
        notes: closeNotes,
      });
      onClose();
    } catch (err) {
      setError(err.message || 'فشل إغلاق الوردية');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="sc-modal" onClick={(e) => e.stopPropagation()}>
        <header className="sc-head">
          <span className="sc-head__icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          </span>
          <div className="sc-head__text">
            <h3>تقفيل الوردية</h3>
            <p>وإصدار تقرير نهاية اليوم (Z-Report)</p>
          </div>
          <button type="button" className="sc-close" onClick={onClose} aria-label="إغلاق">×</button>
        </header>

        <form onSubmit={handleSubmit}>
          <div className="sc-body">
            {error && <div className="form-error-banner">{error}</div>}

            <section className="sc-blind">
              <h4>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22" /></svg>
                العدّ الأعمى (Blind Count)
              </h4>
              <p>اعدّ الكاش الموجود في الدرج فعلًا ودخّل المبلغ. النظام مش هيوريك المبلغ المتوقع قبل ما تدخّل، وبعدها هيقارن ويطلّع أي عجز أو زيادة في التقرير.</p>
              <ol className="sc-steps">
                <li><b>1</b>اعدّ الدرج</li>
                <li><b>2</b>دخّل المبلغ</li>
                <li><b>3</b>أكّد وطلّع التقرير</li>
              </ol>
            </section>

            <div className="sc-field-head">
              <label className="sc-label">النقدية الفعلية في الدرج <span className="sc-req">*</span></label>
              <button type="button" className="sc-toggle" onClick={() => setUseBreakdown(!useBreakdown)}>
                {useBreakdown ? 'إخفاء عدّاد الفئات' : 'استخدام عدّاد الفئات'}
              </button>
            </div>

            <label className="sc-amount">
              <input
                type="number"
                step="0.5"
                min="0"
                inputMode="decimal"
                placeholder="0.00"
                value={useBreakdown ? (calculatedTotal ? calculatedTotal.toFixed(2) : '') : actualCash}
                readOnly={useBreakdown}
                onChange={(e) => setActualCash(e.target.value)}
                autoFocus={!useBreakdown}
              />
              <span>ج.م</span>
            </label>

            {useBreakdown && (
              <div className="sc-denoms">
                <p>عدد كل فئة، والإجمالي بيتحسب لوحده</p>
                <div className="sc-denoms__grid">
                  {DENOMS.map((d) => (
                    <div key={d} className="sc-denom">
                      <span className="sc-denom__lbl">{denomLabel(d)}</span>
                      <button type="button" className="sc-step" onClick={() => bump(d, -1)} aria-label={`تقليل ${denomLabel(d)}`}>−</button>
                      <input
                        type="number"
                        min="0"
                        className="sc-denom__n"
                        placeholder="0"
                        value={cashBreakdown[d]}
                        onChange={(e) => setCashBreakdown((prev) => ({ ...prev, [d]: e.target.value }))}
                      />
                      <button type="button" className="sc-step sc-step--plus" onClick={() => bump(d, 1)} aria-label={`زيادة ${denomLabel(d)}`}>+</button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label className="sc-label sc-label--notes">ملاحظات التقفيل <small>(اختياري)</small></label>
            <textarea
              className="sc-notes"
              placeholder="أي ملاحظات عن الوردية أو تسليم الدرج للمشرف..."
              rows="3"
              value={closeNotes}
              onChange={(e) => setCloseNotes(e.target.value)}
            />
          </div>

          <footer className="sc-foot">
            <button type="submit" className="sc-submit" disabled={loading || !hasAmount}>
              {loading ? 'جاري التقفيل...' : hasAmount ? 'تأكيد التقفيل وإصدار Z-Report' : 'دخّل المبلغ الأول عشان تقفّل'}
            </button>
            <button type="button" className="sc-cancel" onClick={onClose} disabled={loading}>إلغاء</button>
          </footer>
        </form>
      </div>
    </div>
  );
}

export default ShiftCloseModal;
