import { count, money } from './format.js';
import { openWhatsapp } from '../../utils/whatsapp.js';

// Shown after purchase drafts are made: one line per supplier, with the order text ready to send.
function OrderNotice({ result, onClose }) {
  return (
    <section className="rec-notice" role="status">
      <div className="rec-notice-head">
        <strong>اتعمل {count(result.drafts.length)} أمر شراء بإجمالي {money(result.totalAmount)} ج.م</strong>
        <button type="button" className="rec-btn rec-btn--ghost" onClick={onClose}>إغلاق</button>
      </div>
      <p className="rec-muted">الأوامر اتسجّلت كمسودة غير مدفوعة في صفحة الموردين.</p>
      <ul className="rec-notice-list">
        {result.drafts.map((d) => (
          <li key={d.purchaseId}>
            <span><strong>{d.supplierName || 'مورد عام'}</strong> · {d.invoiceNumber} · {money(d.totalAmount)} ج.م</span>
            <button
              type="button"
              className="rec-btn rec-btn--soft"
              disabled={!d.supplierPhone}
              title={d.supplierPhone ? '' : 'مفيش رقم للمورد ده'}
              onClick={() => openWhatsapp(d.supplierPhone, d.whatsappText)}
            >
              ابعت للمورد على واتساب
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default OrderNotice;
