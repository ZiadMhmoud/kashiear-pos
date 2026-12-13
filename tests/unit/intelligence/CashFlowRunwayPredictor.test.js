'use strict';

const Database = require('better-sqlite3');
const CashFlowRunwayPredictor = require('../../../electron/services/intelligence/CashFlowRunwayPredictor');

function dateDaysAgo(daysAgo) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return `${date.toISOString().slice(0, 10)} 12:00:00`;
}

describe('CashFlowRunwayPredictor', () => {
  let db;
  let predictor;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE shifts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actual_cash REAL,
        expected_cash REAL,
        opening_cash REAL
      );
      CREATE TABLE sales (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        total_amount REAL,
        created_at TEXT
      );
      CREATE TABLE shift_expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        amount REAL,
        created_at TEXT
      );
      CREATE TABLE purchases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT,
        remaining_amount REAL,
        payment_status TEXT,
        due_date TEXT,
        created_at TEXT
      );
    `);

    predictor = new CashFlowRunwayPredictor({ db });
  });

  afterEach(() => {
    db.close();
  });

  it('handles cold-start gracefully when sales history is insufficient', () => {
    const res = predictor.predictRunway();
    expect(res.isReliable).toBe(false);
    expect(res.status).toBe('INSUFFICIENT_DATA');
  });

  it('predicts upcoming deficit when upcoming supplier payables exceed daily net flow', () => {
    // Current liquid cash: 5,000 EGP
    db.prepare('INSERT INTO shifts (id, actual_cash) VALUES (1, 5000)').run();

    // 5 active days of sales: 1,000 EGP / day
    for (let day = 1; day <= 5; day++) {
      const dStr = dateDaysAgo(5 - day);
      db.prepare('INSERT INTO sales (total_amount, created_at) VALUES (1000, ?)').run(dStr);
      // Expenses: 200 EGP / day => Net daily inflow = 800 EGP / day
      db.prepare('INSERT INTO shift_expenses (amount, created_at) VALUES (200, ?)').run(dStr);
    }

    // A large supplier bill of 20,000 EGP due in exactly 10 days from today
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + 10);
    const due10Days = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, '0')}-${String(targetDate.getDate()).padStart(2, '0')}`;
    db.prepare(
      "INSERT INTO purchases (invoice_number, remaining_amount, payment_status, due_date) VALUES ('PO-SUP-1', 20000, 'unpaid', ?)"
    ).run(due10Days);

    // In 10 days: Starting 5,000 + 10 * 800 (8,000) = 13,000 EGP.
    // Payables on day 10: 20,000 EGP.
    // Balance on day 10: 13,000 - 20,000 = -7,000 EGP (Deficit!).
    const res = predictor.predictRunway({ lookbackDays: 30, projectionDays: 30 });
    expect(res.isReliable).toBe(true);
    expect(res.runwayDays).toBe(10);
    expect(res.status).toBe('CRITICAL');
    expect(res.deficitAmount).toBe(7000);
    expect(res.message).toContain('خطر سيولة داهم');
    expect(res.message).toContain('بعد 10 يوماً');
  });

  it('returns healthy status when daily net flow is positive with no impending deficit', () => {
    db.prepare('INSERT INTO shifts (id, actual_cash) VALUES (1, 10000)').run();
    for (let day = 1; day <= 5; day++) {
      const dStr = dateDaysAgo(5 - day);
      db.prepare('INSERT INTO sales (total_amount, created_at) VALUES (2000, ?)').run(dStr);
      db.prepare('INSERT INTO shift_expenses (amount, created_at) VALUES (500, ?)').run(dStr);
    }
    // Small payable of 2,000 EGP due in 20 days
    const due20Days = new Date(Date.now() + 20 * 86400000).toISOString().split('T')[0];
    db.prepare(
      "INSERT INTO purchases (invoice_number, remaining_amount, payment_status, due_date) VALUES ('PO-SUP-2', 2000, 'unpaid', ?)"
    ).run(due20Days);

    const res = predictor.predictRunway();
    expect(res.isReliable).toBe(true);
    expect(res.status).toBe('HEALTHY');
    expect(res.runwayDays).toBeNull();
    expect(res.netDailyFlow).toBe(1500);
  });
});
