// Law-practice rules that sit across cases: conflict of interest, the client trust account, fee invoices and full search.
const { db } = require('../../database/db');
const { transactionOf } = require('../../database/transaction');
const { sealField, openField, openFields } = require('../../security/fieldCrypto');
const { normalizeArabic, matchesAllWords, sameParty } = require('../../utils/arabicText');
const { localIso } = require('../../utils/localDate');

const money = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const EXPENSE_TYPES = ['court_fee', 'expert_fee', 'announcement_fee', 'other_expense'];

// ---------- 1. conflict of interest ----------

/**
 * Who stands against whom. Returns one entry per clash:
 *  - opponent_is_client: the opponent is (or was) a client of the office
 *  - client_is_opponent: our new client is the opponent in another file of the office
 */
function findConflicts({ client_id, opponent_name, exclude_case_id = null } = {}) {
  const conflicts = [];
  const opponent = String(opponent_name || '').trim();
  const client = client_id ? db.prepare('SELECT id, name FROM customers WHERE id = ?').get(client_id) : null;

  if (opponent) {
    const casesOf = db.prepare('SELECT id, case_number, status FROM legal_cases WHERE client_id = ? AND id != ? ORDER BY id DESC');
    for (const customer of db.prepare('SELECT id, name, is_active FROM customers').all()) {
      if (!sameParty(customer.name, opponent)) continue;
      const cases = casesOf.all(customer.id, exclude_case_id || 0);
      // a customer with no legal file at all is a retail/other-sector customer, not a client of the office
      if (cases.length === 0) continue;
      conflicts.push({
        kind: 'opponent_is_client',
        customer_id: customer.id,
        name: customer.name,
        former: customer.is_active === 0 || cases.every((row) => row.status === 'closed'),
        cases,
      });
    }
  }

  if (client?.name) {
    const rows = db.prepare('SELECT id, case_number, status, opponent_name FROM legal_cases WHERE id != ? AND client_id != ?')
      .all(exclude_case_id || 0, client.id);
    const cases = rows.filter((row) => sameParty(row.opponent_name, client.name));
    if (cases.length > 0) {
      conflicts.push({ kind: 'client_is_opponent', customer_id: client.id, name: client.name, former: cases.every((row) => row.status === 'closed'), cases });
    }
  }
  return conflicts;
}

function describeConflicts(conflicts) {
  return conflicts.map((conflict) => {
    const files = conflict.cases.slice(0, 3).map((row) => row.case_number).join('، ');
    const when = conflict.former ? 'سابق' : 'حالي';
    return conflict.kind === 'opponent_is_client'
      ? `الخصم "${conflict.name}" موكّل ${when} للمكتب (قضايا: ${files})`
      : `الموكّل "${conflict.name}" خصم في قضايا أخرى للمكتب (قضايا: ${files})`;
  }).join(' | ');
}

// ---------- 2. client trust account ----------

function trustBalance(customerId) {
  return money(db.prepare(`
    SELECT COALESCE(SUM(CASE type WHEN 'deposit' THEN amount ELSE -amount END), 0) AS balance
    FROM client_trust_transactions WHERE customer_id = ?
  `).get(customerId).balance);
}

function insertTrust({ customer_id, case_id = null, type, amount, description = null, financial_id = null, invoice_id = null, user_id = null }) {
  return db.prepare(`
    INSERT INTO client_trust_transactions (customer_id, case_id, type, amount, description, financial_id, invoice_id, user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(customer_id, case_id, type, money(amount), sealField(description), financial_id, invoice_id, user_id).lastInsertRowid;
}

/** Client money is never spent beyond what the office holds for that client. */
function assertTrustCovers(customerId, before, what) {
  const after = trustBalance(customerId);
  if (after < 0 && after < before) {
    throw new Error(`رصيد أمانة الموكل (${before.toLocaleString()} ج.م) لا يكفي ${what}. سجّلها كمصروف على المكتب أو أودع أمانة أولًا.`);
  }
}

/**
 * Keeps the trust account in line with one case_financials row: a deposit is client money in,
 * an expense paid for the client is client money out. Call inside the transaction that changed the row.
 */
function syncFinancialTrust(financialId) {
  const before = db.prepare(`
    SELECT c.client_id FROM case_financials f JOIN legal_cases c ON c.id = f.case_id WHERE f.id = ?
    UNION SELECT customer_id FROM client_trust_transactions WHERE financial_id = ?
  `).all(financialId, financialId);
  const customerId = before[0]?.client_id ?? before[0]?.customer_id;
  const balanceBefore = customerId ? trustBalance(customerId) : 0;

  db.prepare('DELETE FROM client_trust_transactions WHERE financial_id = ?').run(financialId);
  const row = db.prepare(`
    SELECT f.*, c.client_id FROM case_financials f JOIN legal_cases c ON c.id = f.case_id WHERE f.id = ?
  `).get(financialId);
  if (row) {
  const isDeposit = row.type === 'retainer_deposit';
  const isClientExpense = EXPENSE_TYPES.includes(row.type) && row.paid_by_client === 1;
  if (isDeposit || isClientExpense) {
    insertTrust({
      customer_id: row.client_id, case_id: row.case_id, type: isDeposit ? 'deposit' : 'expense', amount: row.amount,
      description: row.description, financial_id: row.id, user_id: row.user_id,
    });
  }
  }
  if (customerId) assertTrustCovers(customerId, balanceBefore, 'لتغطية هذا المصروف أو بعد هذا التعديل');
}

function getTrustAccount(customerId) {
  const rows = db.prepare(`
    SELECT t.*, c.case_number, i.invoice_number
    FROM client_trust_transactions t
    LEFT JOIN legal_cases c ON c.id = t.case_id
    LEFT JOIN legal_fee_invoices i ON i.id = t.invoice_id
    WHERE t.customer_id = ?
    ORDER BY t.created_at DESC, t.id DESC
    LIMIT 300
  `).all(customerId).map((row) => openFields(row, ['description']));
  const totals = db.prepare(`
    SELECT type, COALESCE(SUM(amount), 0) AS total FROM client_trust_transactions WHERE customer_id = ? GROUP BY type
  `).all(customerId);
  const by = Object.fromEntries(totals.map((row) => [row.type, money(row.total)]));
  return {
    customer_id: customerId,
    balance: trustBalance(customerId),
    deposits: by.deposit || 0,
    expenses: by.expense || 0,
    fees_transferred: by.fees_transfer || 0,
    refunded: by.refund || 0,
    transactions: rows,
  };
}

/** Money leaves the trust account only to pay an issued invoice (it becomes the office's money) or back to the client. */
function withdrawTrust({ customer_id, case_id = null, kind, amount, description = null, invoice_id = null, user_id = null }) {
  const run = transactionOf(db).wrap(() => {
    const value = money(amount);
    const before = trustBalance(customer_id);
    if (value > before) {
      throw new Error(`رصيد أمانة الموكل (${before.toLocaleString()} ج.م) أقل من المبلغ المطلوب`);
    }
    if (kind === 'refund') {
      return insertTrust({ customer_id, case_id, type: 'refund', amount: value, description: description || 'رد أمانة للموكل', user_id });
    }

    const invoice = db.prepare('SELECT * FROM legal_fee_invoices WHERE id = ?').get(invoice_id);
    if (!invoice || invoice.status !== 'issued') throw new Error('الفاتورة غير موجودة أو ملغاة');
    if (Number(invoice.client_id) !== Number(customer_id)) throw new Error('الفاتورة لموكل آخر');
    const outstanding = money(invoice.total_amount - invoice.settled_from_trust);
    if (value > outstanding) throw new Error(`المتبقي على الفاتورة ${outstanding.toLocaleString()} ج.م فقط`);

    const id = insertTrust({
      customer_id, case_id: invoice.case_id, type: 'fees_transfer', amount: value,
      description: description || `سداد فاتورة ${invoice.invoice_number} من الأمانة`, invoice_id, user_id,
    });
    // The fee now belongs to the office: it joins the case's fee payments like any cash payment would.
    db.prepare(`
      INSERT INTO case_financials (case_id, type, amount, date, description, paid_by_client, user_id, invoice_id)
      VALUES (?, 'fee_payment', ?, CURRENT_TIMESTAMP, ?, 1, ?, ?)
    `).run(invoice.case_id, value, `سداد فاتورة ${invoice.invoice_number} من أمانة الموكل`, user_id, invoice.id);
    db.prepare('UPDATE legal_cases SET paid_amount = ROUND(paid_amount + ?, 2), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(value, invoice.case_id);
    db.prepare('UPDATE legal_fee_invoices SET settled_from_trust = ROUND(settled_from_trust + ?, 2) WHERE id = ?').run(value, invoice.id);
    return id;
  });
  return run();
}

// ---------- 3. fee invoices ----------

function unbilledForCase(caseId) {
  return {
    time_logs: db.prepare(`
      SELECT t.*, u.full_name AS lawyer_name FROM lawyer_time_logs t LEFT JOIN users u ON u.id = t.lawyer_id
      WHERE t.case_id = ? AND t.invoice_id IS NULL ORDER BY t.date, t.id
    `).all(caseId),
    // only what the office paid itself is charged back: client-paid expenses already came out of the trust account
    expenses: db.prepare(`
      SELECT * FROM case_financials
      WHERE case_id = ? AND invoice_id IS NULL AND paid_by_client = 0 AND type IN (${EXPENSE_TYPES.map(() => '?').join(',')})
      ORDER BY date, id
    `).all(caseId, ...EXPENSE_TYPES).map((row) => openFields(row, ['description'])),
  };
}

function nextInvoiceNumber() {
  const year = localIso().slice(0, 4);
  const last = db.prepare("SELECT invoice_number FROM legal_fee_invoices WHERE invoice_number LIKE ? ORDER BY id DESC LIMIT 1").get(`FEE-${year}-%`);
  const seq = last ? Number(last.invoice_number.split('-')[2]) + 1 : 1;
  return `FEE-${year}-${String(seq).padStart(4, '0')}`;
}

function getFeeInvoice(id) {
  const invoice = db.prepare(`
    SELECT i.*, c.case_number, c.court_name, cust.name AS client_name, cust.phone AS client_phone
    FROM legal_fee_invoices i
    JOIN legal_cases c ON c.id = i.case_id
    JOIN customers cust ON cust.id = i.client_id
    WHERE i.id = ?
  `).get(id);
  if (!invoice) return null;
  invoice.lines = db.prepare('SELECT * FROM legal_fee_invoice_lines WHERE invoice_id = ? ORDER BY id').all(id);
  return invoice;
}

function getFeeInvoicesByCase(caseId) {
  return db.prepare('SELECT * FROM legal_fee_invoices WHERE case_id = ? ORDER BY id DESC').all(caseId);
}

function createFeeInvoice({ case_id, time_log_ids = [], expense_ids = [], fee = null, vat_rate = 0, notes = null, user_id = null }) {
  const run = transactionOf(db).wrap(() => {
    const legalCase = db.prepare('SELECT id, client_id FROM legal_cases WHERE id = ?').get(case_id);
    if (!legalCase) throw new Error('ملف القضية غير موجود');

    const lines = [];
    const logs = [...new Set(time_log_ids.map(Number))].map((id) => {
      const row = db.prepare('SELECT * FROM lawyer_time_logs WHERE id = ? AND case_id = ? AND invoice_id IS NULL').get(id, case_id);
      if (!row) throw new Error('سجل ساعات غير موجود أو سبق فوترته');
      return row;
    });
    for (const log of logs) {
      lines.push({ kind: 'time', source_id: log.id, quantity: log.hours, amount: money(log.total_amount), description: `${log.activity_description} (${log.hours} ساعة × ${log.hourly_rate})` });
    }
    if (fee && Number(fee.amount) > 0) {
      if (!String(fee.description || '').trim()) throw new Error('وصف بند الأتعاب مطلوب');
      lines.push({ kind: 'fee', source_id: null, quantity: 1, amount: money(fee.amount), description: String(fee.description).trim() });
    }
    const expenses = [...new Set(expense_ids.map(Number))].map((id) => {
      const row = db.prepare(`SELECT * FROM case_financials WHERE id = ? AND case_id = ? AND invoice_id IS NULL AND paid_by_client = 0 AND type IN (${EXPENSE_TYPES.map(() => '?').join(',')})`)
        .get(id, case_id, ...EXPENSE_TYPES);
      if (!row) throw new Error('مصروف غير موجود أو سبق تحميله على فاتورة');
      return row;
    });
    for (const expense of expenses) {
      lines.push({ kind: 'expense', source_id: expense.id, quantity: 1, amount: money(expense.amount), description: openField(expense.description) || 'مصروف قضائي' });
    }
    if (lines.length === 0) throw new Error('اختر ساعات أو مصروفات أو أضف بند أتعاب');

    const rate = Math.min(Math.max(Number(vat_rate) || 0, 0), 100);
    const feesNet = money(lines.filter((line) => line.kind !== 'expense').reduce((sum, line) => sum + line.amount, 0));
    const vat = money(feesNet * rate / 100);
    const expensesTotal = money(lines.filter((line) => line.kind === 'expense').reduce((sum, line) => sum + line.amount, 0));
    const total = money(feesNet + vat + expensesTotal);
    if (total <= 0) throw new Error('إجمالي الفاتورة صفر');

    const invoiceId = db.prepare(`
      INSERT INTO legal_fee_invoices
        (invoice_number, case_id, client_id, issue_date, fees_net, vat_rate, vat_amount, fees_total, expenses_total, total_amount, notes, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(nextInvoiceNumber(), case_id, legalCase.client_id, localIso(), feesNet, rate, vat, money(feesNet + vat), expensesTotal, total, notes || null, user_id).lastInsertRowid;

    const insertLine = db.prepare('INSERT INTO legal_fee_invoice_lines (invoice_id, kind, source_id, description, quantity, amount) VALUES (?, ?, ?, ?, ?, ?)');
    for (const line of lines) insertLine.run(invoiceId, line.kind, line.source_id, line.description, line.quantity, line.amount);
    for (const log of logs) db.prepare('UPDATE lawyer_time_logs SET invoice_id = ?, is_billed = 1 WHERE id = ?').run(invoiceId, log.id);
    for (const expense of expenses) db.prepare('UPDATE case_financials SET invoice_id = ? WHERE id = ?').run(invoiceId, expense.id);
    return invoiceId;
  });
  return getFeeInvoice(run());
}

function voidFeeInvoice(id) {
  const run = transactionOf(db).wrap(() => {
    const invoice = db.prepare('SELECT * FROM legal_fee_invoices WHERE id = ?').get(id);
    if (!invoice) throw new Error('الفاتورة غير موجودة');
    if (invoice.status === 'void') return;
    if (invoice.settled_from_trust > 0) throw new Error('الفاتورة سُدد جزء منها من الأمانة، لا يمكن إلغاؤها');
    if (['submitted', 'valid'].includes(invoice.eta_status)) {
      throw new Error('الفاتورة مرسلة لمصلحة الضرائب، يُلغى أثرها بإشعار خصم وليس بإلغائها هنا');
    }
    db.prepare("UPDATE legal_fee_invoices SET status = 'void', eta_status = CASE WHEN eta_status IS NULL THEN NULL ELSE 'cancelled' END WHERE id = ?").run(id);
    db.prepare('UPDATE lawyer_time_logs SET invoice_id = NULL, is_billed = 0 WHERE invoice_id = ?').run(id);
    db.prepare("UPDATE case_financials SET invoice_id = NULL WHERE invoice_id = ? AND type != 'fee_payment'").run(id);
  });
  run();
  return getFeeInvoice(id);
}

function setInvoiceEta(id, { status, documentJson, documentUuid, longId, error }) {
  db.prepare(`
    UPDATE legal_fee_invoices SET
      eta_status = ?,
      eta_document_json = COALESCE(?, eta_document_json),
      eta_document_uuid = COALESCE(?, eta_document_uuid),
      eta_long_id = COALESCE(?, eta_long_id),
      eta_error = ?
    WHERE id = ?
  `).run(status, documentJson ?? null, documentUuid ?? null, longId ?? null, error ?? null, id);
}

function listInvoicesForEta(statuses, limit = 20) {
  return db.prepare(`
    SELECT * FROM legal_fee_invoices
    WHERE status = 'issued' AND eta_status IN (${statuses.map(() => '?').join(',')})
    ORDER BY id LIMIT ?
  `).all(...statuses, limit);
}

// ---------- 4. full search ----------

// shortcut: every searchable column is read and matched in JS so Arabic spellings fold and sealed notes can be read;
// fine for an office's lifetime of files (tens of thousands of rows), move to an FTS table if a firm outgrows it.
const SOURCES = [
  { label: 'رقم القضية', sql: 'SELECT c.id AS case_id, c.case_number AS a FROM legal_cases c' },
  { label: 'المحكمة والدائرة', sql: "SELECT c.id AS case_id, c.court_name || ' ' || COALESCE(c.circuit_name, '') AS a FROM legal_cases c" },
  { label: 'موضوع الدعوى', sql: 'SELECT c.id AS case_id, c.subject AS a FROM legal_cases c', sealed: true },
  { label: 'الخصم ومحاميه', sql: "SELECT c.id AS case_id, c.opponent_name || ' ' || COALESCE(c.opponent_lawyer, '') AS a FROM legal_cases c" },
  { label: 'الموكل', sql: "SELECT c.id AS case_id, cust.name || ' ' || COALESCE(cust.phone, '') AS a FROM legal_cases c JOIN customers cust ON cust.id = c.client_id" },
  { label: 'ملاحظات القضية', sql: "SELECT c.id AS case_id, COALESCE(c.notes, '') || ' ' || COALESCE(c.power_of_attorney_num, '') AS a FROM legal_cases c", sealed: true },
  { label: 'الجلسات', sql: "SELECT s.case_id, COALESCE(s.session_reason, '') || ' ' || COALESCE(s.court_room, '') AS a FROM court_sessions s" },
  { label: 'الجلسات', sql: "SELECT s.case_id, COALESCE(s.decision, '') AS a FROM court_sessions s", sealed: true },
  { label: 'الجلسات', sql: "SELECT s.case_id, COALESCE(s.notes, '') AS a FROM court_sessions s", sealed: true },
  { label: 'المهام والمواعيد', sql: 'SELECT t.case_id, t.title AS a FROM legal_case_tasks t' },
  { label: 'المهام والمواعيد', sql: "SELECT t.case_id, COALESCE(t.description, '') AS a FROM legal_case_tasks t", sealed: true },
  { label: 'المستندات', sql: 'SELECT d.case_id, d.title AS a FROM case_documents d' },
  { label: 'المستندات', sql: "SELECT d.case_id, COALESCE(d.notes, '') AS a FROM case_documents d", sealed: true },
  { label: 'الماليات', sql: "SELECT f.case_id, COALESCE(f.receipt_number, '') AS a FROM case_financials f" },
  { label: 'الماليات', sql: "SELECT f.case_id, COALESCE(f.description, '') AS a FROM case_financials f", sealed: true },
  { label: 'ساعات العمل', sql: 'SELECT l.case_id, l.activity_description AS a FROM lawyer_time_logs l' },
  // a client's calls and notes belong to every file of that client
  { label: 'تواصل مع الموكل', sql: "SELECT c.id AS case_id, i.subject AS a FROM legal_client_interactions i JOIN legal_cases c ON c.client_id = i.customer_id", sealed: true },
  { label: 'تواصل مع الموكل', sql: "SELECT c.id AS case_id, COALESCE(i.details, '') AS a FROM legal_client_interactions i JOIN legal_cases c ON c.client_id = i.customer_id", sealed: true },
];

const visibleClause = (visibleTo) => (visibleTo
  ? ` AND ${Math.trunc(Number(visibleTo.userId))} = (SELECT assigned_lawyer_id FROM legal_cases WHERE id = %CASE%)${visibleTo.open ? ' OR 1' : ''}`
  : '');

/** case id -> labels of where the words were found. Every word must be in the same field group. */
function matchCases(query, visibleTo = null) {
  const found = new Map();
  if (!normalizeArabic(query)) return found;
  const allowed = visibleTo
    ? new Set(db.prepare(`SELECT id FROM legal_cases c WHERE (c.assigned_lawyer_id = ?${visibleTo.open ? ' OR c.is_confidential = 0' : ''})`).all(Math.trunc(Number(visibleTo.userId))).map((row) => row.id))
    : null;
  for (const source of SOURCES) {
    let rows;
    try { rows = db.prepare(source.sql).all(); } catch { continue; } // a table this install does not have
    for (const row of rows) {
      if (allowed && !allowed.has(row.case_id)) continue;
      const text = source.sealed ? openFields({ a: row.a }, ['a']).a : row.a;
      if (!matchesAllWords(text, query)) continue;
      if (!found.has(row.case_id)) found.set(row.case_id, new Set());
      found.get(row.case_id).add(source.label);
    }
  }
  return found;
}

function searchLegal(query, visibleTo = null, limit = 40) {
  const found = matchCases(query, visibleTo);
  if (found.size === 0) return [];
  const ids = [...found.keys()].slice(0, 500);
  const rows = db.prepare(`
    SELECT c.id, c.case_number, c.court_name, c.subject, c.status, c.opponent_name, cust.name AS client_name
    FROM legal_cases c LEFT JOIN customers cust ON cust.id = c.client_id
    WHERE c.id IN (${ids.map(() => '?').join(',')})
    ORDER BY c.updated_at DESC LIMIT ?
  `).all(...ids, limit);
  return rows.map((row) => ({ ...openFields(row, ['subject']), found_in: [...found.get(row.id)] }));
}

module.exports = {
  findConflicts,
  describeConflicts,
  trustBalance,
  syncFinancialTrust,
  getTrustAccount,
  withdrawTrust,
  unbilledForCase,
  createFeeInvoice,
  getFeeInvoice,
  getFeeInvoicesByCase,
  voidFeeInvoice,
  setInvoiceEta,
  listInvoicesForEta,
  matchCases,
  searchLegal,
};
