// Law firm rules: conflict of interest, appeal deadline on judgment, client trust account, fee invoices, full search.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn(() => ({ id: 1 })) }));
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const casesService = require('../../electron/services/cases.service');
const casesRepo = require('../../electron/repositories/cases.repository');
const { normalizeArabic, sameParty } = require('../../electron/utils/arabicText');

describe('law practice rules', () => {
  let userId; let ahmed; let sara; let caseA;

  const addCustomer = (name) => Number(db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run(name, '0100').lastInsertRowid);
  const baseCase = (clientId, opponent, number) => ({
    case_number: number, court_name: 'محكمة شمال القاهرة', client_id: clientId, opponent_name: opponent, subject: 'مطالبة مالية',
    case_type: 'civil', conflict_acknowledged: true, assigned_lawyer_id: userId,
  });

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    runAllMigrations();
    userId = Number(db.prepare("INSERT INTO users (username, password_hash, role, full_name, is_active) VALUES ('l1', 'x', 'admin', 'محامي', 1)").run().lastInsertRowid);
    ahmed = addCustomer('أحمد محمود');
    sara = addCustomer('سارة علي');
    caseA = casesService.createCase(baseCase(ahmed, 'شركة النور للتجارة', '10 لسنة 2026')).id;
  });
  afterAll(() => {
    console.log.mockRestore();
    closeDatabase();
  });

  test('Arabic spellings fold together', () => {
    expect(normalizeArabic('أحمد  مُحَمَّد')).toBe('احمد محمد');
    expect(sameParty('احمد محمود', 'أحمد محمود علي')).toBe(true);
    expect(sameParty('علي', 'علي حسن')).toBe(false); // too short to call the same person
  });

  describe('conflict of interest', () => {
    test('an opponent who is already a client blocks the file until acknowledged', () => {
      const data = { ...baseCase(sara, 'احمد محمود', '11 لسنة 2026'), conflict_acknowledged: false };
      expect(() => casesService.createCase(data)).toThrow(/تضارب مصالح.*موكّل حالي/);
      expect(casesService.createCase({ ...data, conflict_acknowledged: true }).id).toBeGreaterThan(0);
    });

    test('a new client who is the opponent in another file is flagged', () => {
      const conflicts = casesService.checkConflicts({ client_id: addCustomer('شركة النور للتجارة'), opponent_name: 'طرف جديد' });
      expect(conflicts.map((c) => c.kind)).toEqual(['client_is_opponent']);
    });

    test('editing a file does not reopen the question, changing the parties does', () => {
      const id = casesService.createCase(baseCase(sara, 'احمد محمود', '13 لسنة 2026')).id; // opened knowingly
      expect(() => casesService.updateCase(id, { client_id: sara, opponent_name: 'احمد محمود', subject: 'موضوع معدّل' })).not.toThrow();
      expect(() => casesService.updateCase(id, { opponent_name: 'سارة علي' })).toThrow(/تضارب مصالح/);
    });

    test('no clash, no block', () => {
      expect(() => casesService.createCase({ ...baseCase(sara, 'خصم لا علاقة له', '12 لسنة 2026'), conflict_acknowledged: false })).not.toThrow();
    });
  });

  describe('appeal deadline from the judgment', () => {
    const judged = (caseId, date, kind) => {
      const session = db.prepare("INSERT INTO court_sessions (case_id, session_date, status) VALUES (?, ?, 'scheduled')").run(caseId, `${date}T10:00`).lastInsertRowid;
      casesService.recordSessionOutcome(session, { outcome: 'judged', verdict_result: 'favorable', judgment_kind: kind }, { id: userId });
      return db.prepare("SELECT * FROM legal_case_tasks WHERE case_id = ? AND kind = 'deadline' ORDER BY id DESC").get(caseId);
    };

    test('civil judgment opens a 40-day appeal deadline', () => {
      const task = judged(caseA, '2030-03-01', 'ordinary');
      expect(task.deadline_days).toBe(40);
      expect(task.deadline_start_date).toBe('2030-03-01');
      expect(task.due_at).toBe('2030-04-10T23:59:00');
    });

    test('summary judgment is 15 days and an appeal-court judgment goes to cassation in 60', () => {
      const other = casesService.createCase(baseCase(ahmed, 'خصم آخر', '20 لسنة 2026')).id;
      expect(judged(other, '2030-05-01', 'summary').deadline_days).toBe(15);
      const third = casesService.createCase(baseCase(ahmed, 'خصم ثالث', '21 لسنة 2026')).id;
      expect(judged(third, '2030-05-01', 'appellate').deadline_days).toBe(60);
    });

    test('a last day on a holiday is named in the description, not moved', () => {
      db.exec("CREATE TABLE IF NOT EXISTS appointment_holidays (id INTEGER PRIMARY KEY, name TEXT, resource_id INTEGER, start_date TEXT, end_date TEXT, start_time TEXT, end_time TEXT)");
      db.prepare("INSERT INTO appointment_holidays (name, start_date, end_date) VALUES ('عيد', '2030-06-10', '2030-06-12')").run();
      const id = casesService.createCase(baseCase(ahmed, 'خصم رابع', '22 لسنة 2026')).id;
      const task = judged(id, '2030-05-26', 'summary'); // 15 days -> 2030-06-10
      expect(task.due_at).toBe('2030-06-10T23:59:00');
      expect(require('../../electron/security/fieldCrypto').openField(task.description)).toContain('2030-06-13'); // sealed in the table
    });
  });

  describe('client trust account', () => {
    test('deposits are client money and expenses paid from them reduce it', () => {
      casesService.createFinancial({ case_id: caseA, type: 'retainer_deposit', amount: 5000, user_id: userId });
      casesService.createFinancial({ case_id: caseA, type: 'court_fee', amount: 1200, paid_by_client: 1, user_id: userId });
      expect(casesService.getTrustAccount(ahmed).balance).toBe(3800);
    });

    test('client money is never spent beyond what is held', () => {
      expect(() => casesService.createFinancial({ case_id: caseA, type: 'expert_fee', amount: 9000, paid_by_client: 1 })).toThrow(/لا يكفي/);
      expect(casesService.getTrustAccount(ahmed).balance).toBe(3800);
      expect(db.prepare("SELECT COUNT(*) AS n FROM case_financials WHERE type = 'expert_fee'").get().n).toBe(0);
    });

    test('an office-paid expense never touches the trust account', () => {
      casesService.createFinancial({ case_id: caseA, type: 'announcement_fee', amount: 300, paid_by_client: 0 });
      expect(casesService.getTrustAccount(ahmed).balance).toBe(3800);
    });

    test('a deposit that covers spent money cannot be removed', () => {
      const deposit = db.prepare("SELECT id FROM case_financials WHERE type = 'retainer_deposit'").get().id;
      expect(() => casesService.deleteFinancial(deposit)).toThrow(/لا يكفي/);
      expect(db.prepare('SELECT COUNT(*) AS n FROM case_financials WHERE id = ?').get(deposit).n).toBe(1);
    });

    test('refund cannot exceed the balance', () => {
      expect(() => casesService.withdrawTrust({ customer_id: ahmed, kind: 'refund', amount: 99999 })).toThrow(/أقل من المبلغ/);
      casesService.withdrawTrust({ customer_id: ahmed, kind: 'refund', amount: 800 });
      expect(casesService.getTrustAccount(ahmed).balance).toBe(3000);
    });
  });

  describe('fee invoices', () => {
    let invoice;
    test('bills hours and office-paid expenses, VAT on fees only', () => {
      db.prepare("INSERT INTO lawyer_time_logs (case_id, lawyer_id, hours, hourly_rate, total_amount, activity_description, date) VALUES (?, ?, 2, 500, 1000, 'صياغة مذكرة', '2030-01-02')").run(caseA, userId);
      const unbilled = casesService.getUnbilledForCase(caseA);
      expect(unbilled.time_logs).toHaveLength(1);
      expect(unbilled.expenses.map((e) => e.type)).toEqual(['announcement_fee']); // trust-paid expenses are not billed again

      invoice = casesService.createFeeInvoice({
        case_id: caseA, vat_rate: 14, time_log_ids: [unbilled.time_logs[0].id], expense_ids: [unbilled.expenses[0].id],
        fee: { description: 'أتعاب رفع الدعوى', amount: 1000 },
      }, userId);
      expect(invoice.fees_net).toBe(2000);
      expect(invoice.vat_amount).toBe(280);
      expect(invoice.expenses_total).toBe(300);
      expect(invoice.total_amount).toBe(2580);
      expect(invoice.invoice_number).toMatch(/^FEE-\d{4}-0001$/);
    });

    test('billed hours and expenses are locked and not billed twice', () => {
      expect(casesService.getUnbilledForCase(caseA).time_logs).toHaveLength(0);
      const log = db.prepare('SELECT id FROM lawyer_time_logs WHERE invoice_id IS NOT NULL').get().id;
      expect(() => casesService.deleteTimeLog(log)).toThrow(/فاتورة/);
      expect(() => casesService.createFeeInvoice({ case_id: caseA, time_log_ids: [log] }, userId)).toThrow(/سبق فوترته/);
    });

    test('an invoice is settled from the trust account and the money becomes office fees', () => {
      casesService.withdrawTrust({ customer_id: ahmed, kind: 'fees_transfer', amount: 1000, invoice_id: invoice.id, case_id: caseA });
      expect(casesService.getTrustAccount(ahmed).balance).toBe(2000);
      expect(casesService.getFeeInvoice(invoice.id).settled_from_trust).toBe(1000);
      expect(db.prepare('SELECT paid_amount FROM legal_cases WHERE id = ?').get(caseA).paid_amount).toBe(1000);
      expect(() => casesService.withdrawTrust({ customer_id: ahmed, kind: 'fees_transfer', amount: 1600, invoice_id: invoice.id })).toThrow(/المتبقي/);
    });

    test('an invoice with money settled cannot be voided', () => {
      expect(() => casesService.voidFeeInvoice(invoice.id)).toThrow(/سُدد/);
    });

    test('voiding releases hours and expenses', () => {
      const other = casesService.createCase(baseCase(sara, 'خصم خامس', '30 لسنة 2026')).id;
      db.prepare("INSERT INTO lawyer_time_logs (case_id, lawyer_id, hours, hourly_rate, total_amount, activity_description, date) VALUES (?, ?, 1, 300, 300, 'حضور', '2030-01-03')").run(other, userId);
      const log = casesService.getUnbilledForCase(other).time_logs[0].id;
      const made = casesService.createFeeInvoice({ case_id: other, time_log_ids: [log] }, userId);
      casesService.voidFeeInvoice(made.id);
      expect(casesService.getUnbilledForCase(other).time_logs).toHaveLength(1);
    });

    test('ETA is off in tests: the invoice is issued without a tax document', () => {
      expect(casesService.getFeeInvoice(invoice.id).eta_status).toBeNull();
    });
  });

  describe('full search', () => {
    test('finds a case through a session note, a task and the opponent lawyer, folding Arabic spellings', () => {
      const session = db.prepare("INSERT INTO court_sessions (case_id, session_date, session_reason, status) VALUES (?, '2031-01-01T10:00', 'سماع شهود الإثبات', 'scheduled')").run(caseA).lastInsertRowid;
      expect(session).toBeGreaterThan(0);
      db.prepare("INSERT INTO legal_case_tasks (case_id, title, due_at) VALUES (?, 'تجهيز صور المستندات', '2031-01-02T09:00:00')").run(caseA);
      db.prepare('UPDATE legal_cases SET opponent_lawyer = ? WHERE id = ?').run('الأستاذ إبراهيم', caseA);

      expect(casesRepo.getAllCases({ search: 'سماع الشهود' })).toHaveLength(0); // "الشهود" is not "شهود الإثبات" word-for-word
      expect(casesRepo.getAllCases({ search: 'شهود الاثبات' }).map((c) => c.id)).toContain(caseA); // ا / إ folded
      expect(casesRepo.getAllCases({ search: 'صور المستندات' }).map((c) => c.id)).toContain(caseA);
      expect(casesRepo.getAllCases({ search: 'ابراهيم' }).map((c) => c.id)).toContain(caseA);
    });

    test('also reads sealed notes and tells where it matched', () => {
      casesService.updateCase(caseA, { notes: 'الموكل يفضل التواصل مساءً' });
      const hits = casesService.searchLegal('التواصل مساء');
      expect(hits[0].id).toBe(caseA);
      expect(hits[0].found_in).toContain('ملاحظات القضية');
    });

    test('a lawyer limited to their own files does not find others', () => {
      const hits = casesService.searchLegal('شهود', { userId: userId + 999, open: false });
      expect(hits).toHaveLength(0);
    });

    test('status counts follow the same search', () => {
      expect(casesService.getCaseStatusCounts({ search: 'ابراهيم' }).all).toBe(1);
    });
  });
});
