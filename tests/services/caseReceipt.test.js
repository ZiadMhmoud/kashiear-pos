// The printable case receipt and fee invoice: what they show, what they escape, what they refuse.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn(() => ({ id: 1 })) }));
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const casesService = require('../../electron/services/cases.service');
const { getReceiptHtml, getFeeInvoiceHtml } = require('../../electron/services/caseReceipt.service');

describe('case receipt and fee invoice printouts', () => {
  let userId; let caseId;

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    runAllMigrations();
    userId = Number(db.prepare("INSERT INTO users (username, password_hash, role, full_name, is_active) VALUES ('r1', 'x', 'admin', 'أ. منى', 1)").run().lastInsertRowid);
    const client = Number(db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run('موكل الإيصالات', '0100').lastInsertRowid);
    caseId = casesService.createCase({
      case_number: '77 لسنة 2026', court_name: 'محكمة جنوب القاهرة', client_id: client, opponent_name: 'خصم', subject: 'مطالبة',
      case_type: 'civil', conflict_acknowledged: true, assigned_lawyer_id: userId,
    }).id;
  });
  afterAll(() => {
    console.log.mockRestore();
    closeDatabase();
  });

  describe('financial receipt', () => {
    test('shows case, client, court, type, recorder and the receipt number', () => {
      const f = casesService.createFinancial({ case_id: caseId, type: 'retainer_deposit', amount: 2500.5, receipt_number: 'R-100', description: 'دفعة أولى', user_id: userId });
      const html = getReceiptHtml(f.id);
      expect(html).toContain('77 لسنة 2026');
      expect(html).toContain('موكل الإيصالات');
      expect(html).toContain('محكمة جنوب القاهرة');
      expect(html).toContain('إيداع أمانة من الموكل');
      expect(html).toContain('أ. منى');
      expect(html).toContain('R-100');
      expect(html).toContain('دفعة أولى');
    });

    test('without a receipt number it falls back to TX-<id>', () => {
      const f = casesService.createFinancial({ case_id: caseId, type: 'retainer_deposit', amount: 100 });
      expect(getReceiptHtml(f.id)).toContain(`TX-${f.id}`);
    });

    test('user text cannot inject markup into the printout', () => {
      const f = casesService.createFinancial({ case_id: caseId, type: 'retainer_deposit', amount: 10, description: '<script>alert(1)</script>"x"' });
      const html = getReceiptHtml(f.id);
      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&quot;x&quot;');
    });

    test('fee payments are summed to the piastre, not as floating point', () => {
      const before = db.prepare('SELECT paid_amount FROM legal_cases WHERE id = ?').get(caseId).paid_amount;
      casesService.createFinancial({ case_id: caseId, type: 'fee_payment', amount: 0.1 });
      casesService.createFinancial({ case_id: caseId, type: 'fee_payment', amount: 0.2 });
      const after = db.prepare('SELECT paid_amount FROM legal_cases WHERE id = ?').get(caseId).paid_amount;
      expect(after).toBe(Math.round((before + 0.3) * 100) / 100);
    });

    test('a zero, negative or non-numeric amount and an unknown type never produce a receipt', () => {
      for (const amount of [0, -5, 'abc']) {
        expect(() => casesService.createFinancial({ case_id: caseId, type: 'fee_payment', amount })).toThrow('المبلغ يجب أن يكون أكبر من الصفر');
      }
      expect(() => casesService.createFinancial({ case_id: caseId, type: 'gift', amount: 10 })).toThrow('نوع الحركة المالية غير صحيح');
    });

    test('an unknown transaction is refused', () => {
      expect(() => getReceiptHtml(999999)).toThrow('الحركة المالية غير موجودة');
    });
  });

  describe('fee invoice', () => {
    let invoice;
    beforeAll(() => {
      db.prepare("INSERT INTO lawyer_time_logs (case_id, lawyer_id, hours, hourly_rate, total_amount, activity_description, date) VALUES (?, ?, 2, 500, 1000, 'صياغة مذكرة', '2030-01-02')").run(caseId, userId);
      const log = casesService.getUnbilledForCase(caseId).time_logs[0].id;
      invoice = casesService.createFeeInvoice({ case_id: caseId, vat_rate: 14, time_log_ids: [log], fee: { description: 'أتعاب رفع الدعوى', amount: 1000 } }, userId);
    });

    test('lists the fee lines, VAT, and the invoice number', () => {
      const html = getFeeInvoiceHtml(invoice.id);
      expect(html).toContain(invoice.invoice_number);
      expect(html).toContain('أتعاب رفع الدعوى');
      expect(html).toContain('ضريبة القيمة المضافة (14%)');
      expect(html).toContain('موكل الإيصالات');
      expect(html).not.toContain('مصروفات قضائية مستردة'); // no expenses billed on this one
    });

    test('says plainly when the tax e-invoice is not enabled', () => {
      expect(getFeeInvoiceHtml(invoice.id)).toContain('الفاتورة الإلكترونية لمصلحة الضرائب غير مفعّلة');
    });

    test('shows what was already settled from the client trust account', () => {
      casesService.createFinancial({ case_id: caseId, type: 'retainer_deposit', amount: 5000 });
      casesService.withdrawTrust({ customer_id: casesService.getCaseById(caseId).client_id, kind: 'fees_transfer', amount: 500, invoice_id: invoice.id, case_id: caseId });
      expect(getFeeInvoiceHtml(invoice.id)).toContain('سُدد من أمانة الموكل');
    });

    test('an unknown invoice is refused', () => {
      expect(() => getFeeInvoiceHtml(999999)).toThrow('الفاتورة غير موجودة');
    });
  });
});
