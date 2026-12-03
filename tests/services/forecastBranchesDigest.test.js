// Weekly forecast with a crew hint, branch comparison and the morning digest, on a real schema.
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const mockDb = new Database(':memory:');
mockDb.pragma('foreign_keys = ON');

jest.mock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn(() => ({ id: 1 })) }));

const authService = require('../../electron/services/auth.service');
const notifications = require('../../electron/services/notifications.service');
const settings = require('../../electron/repositories/settings.repository');
const usersRepo = require('../../electron/repositories/users.repository');
const inventoryRepo = require('../../electron/repositories/inventory.repository');
const { getWeeklyForecast } = require('../../electron/services/weeklyForecast.service');
const { getBranchComparison } = require('../../electron/services/branchComparison.service');
const { notifyMorningDigest, getDigestSettings, setDigestSettings } = require('../../electron/services/morningDigest.service');
const productsRepo = require('../../electron/repositories/products.repository');
const variantsRepo = require('../../electron/repositories/productVariants.repository');

const NOW = new Date(2026, 11, 3, 10, 0, 0); // a Thursday morning
const dayStr = (daysAgo) => {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const sale = (daysAgo, total, branchId = null) => mockDb
  .prepare("INSERT INTO sales (total_amount, payment_method, branch_id, created_at) VALUES (?, 'cash', ?, ?)")
  .run(total, branchId, `${dayStr(daysAgo)} 12:00:00`);
const login = (u, p) => authService.login(u, p);

let admin;
beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf-8'));
  inventoryRepo.createBranch({ name: 'الفرع الرئيسي' });
  const bcrypt = require('bcryptjs');
  admin = usersRepo.create({ username: 'admin', passwordHash: bcrypt.hashSync('admin123', 4), role: 'admin', forcePasswordChange: false });
  usersRepo.create({ username: 'cashier', passwordHash: bcrypt.hashSync('cash123', 4), role: 'cashier', forcePasswordChange: false });
  login('admin', 'admin123');
});
afterAll(() => { console.log.mockRestore(); mockDb.close(); });

describe('weekly forecast', () => {
  test('with only a few selling days it says how many it still needs', () => {
    for (let d = 1; d <= 5; d += 1) sale(d, 1000);
    expect(getWeeklyForecast({ now: NOW })).toEqual({ ready: false, activeDays: 5, needed: 14 });
  });

  test('a day that is always busier is flagged busy, and each day carries last week for comparison', () => {
    mockDb.exec('DELETE FROM sales');
    for (let d = 1; d <= 56; d += 1) {
      const weekday = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - d).getDay();
      for (let i = 0; i < (weekday === 5 ? 3 : 1); i += 1) sale(d, 1000); // Fridays have three times the orders
    }
    const week = getWeeklyForecast({ now: NOW });
    expect(week.ready).toBe(true);
    expect(week.days).toHaveLength(7);
    expect(week.days[0].date).toBe(dayStr(0)); // starts today
    const friday = week.days.find((d) => d.weekday === 'الجمعة');
    expect(friday.level).toBe('busy');
    expect(friday.expectedRevenue).toBeGreaterThan(week.days.find((d) => d.weekday === 'الأحد').expectedRevenue * 2);
    expect(week.days.find((d) => d.weekday === 'الأحد').level).toBe('slow');
    expect(week.weekTotal).toBe(week.days.reduce((s, d) => s + d.expectedRevenue, 0));
    expect(friday.lastWeekRevenue).toBe(3000);
    expect(friday.expectedOrders).toBeGreaterThan(week.days.find((d) => d.weekday === 'الأحد').expectedOrders);
    expect(week.peak.days).toEqual(['الجمعة']);
    expect(week.peak.liftPct).toBeGreaterThan(50);
    expect(week.days.every((d) => d.suggestedStaff === undefined)).toBe(true); // crew only on request
    expect(week.typicalCrew).toBeNull();
  });

  test('the crew hint appears only once enough attendance is recorded, and stays within 60%-150% of the usual', () => {
    const asked = { now: NOW, withCrew: true };
    expect(getWeeklyForecast(asked).days.every((d) => d.suggestedStaff === undefined)).toBe(true); // no attendance yet

    const cashier = usersRepo.getByUsername('cashier').id;
    for (let d = 1; d <= 10; d += 1) {
      for (const userId of [admin.id ?? usersRepo.getByUsername('admin').id, cashier]) {
        mockDb.prepare('INSERT INTO attendance_records (user_id, attendance_date, check_in) VALUES (?, ?, ?)').run(userId, dayStr(d), '09:00');
      }
    }
    const week = getWeeklyForecast(asked);
    expect(week.typicalCrew).toBe(2);
    const friday = week.days.find((d) => d.weekday === 'الجمعة');
    const sunday = week.days.find((d) => d.weekday === 'الأحد');
    expect(friday.suggestedStaff).toBe(3); // 2 x the 1.5 cap
    expect(sunday.suggestedStaff).toBe(2); // about 0.78 of the usual, rounded up, never below one
    for (const d of week.days) { expect(d.suggestedStaff).toBeGreaterThanOrEqual(1); expect(d.suggestedStaff).toBeLessThanOrEqual(3); }
  });

  test('a cashier cannot see the takings forecast', () => {
    login('cashier', 'cash123');
    try { expect(() => getWeeklyForecast({ now: NOW })).toThrow(); } finally { login('admin', 'admin123'); }
  });
});

describe('branch comparison', () => {
  test('with a single branch there is nothing to compare', () => {
    expect(getBranchComparison({ now: NOW })).toEqual({ ready: false, branches: 1 });
  });

  test('ranks branches by the last 30 days, with share, average invoice and change on the 30 before', () => {
    mockDb.exec('DELETE FROM sales');
    const main = inventoryRepo.getBranches()[0].id;
    const second = inventoryRepo.createBranch({ name: 'فرع المعادي' });
    const secondId = typeof second === 'object' ? second.id : Number(second);
    sale(2, 600, main); sale(5, 400, main);          // 1000 over 2 invoices now
    sale(40, 500, main);                              // 500 in the period before: +100%
    sale(3, 3000, secondId);                          // 3000 now, nothing before: no percentage
    sale(1, 250, null);                               // a sale with no branch is shown, not hidden

    const view = getBranchComparison({ now: NOW });
    expect(view.ready).toBe(true);
    expect(view.total).toBe(4250);
    expect(view.branches.map((b) => b.name)).toEqual(['فرع المعادي', 'الفرع الرئيسي', 'غير محدد الفرع']);

    const [far, home, none] = view.branches;
    expect(far).toMatchObject({ revenue: 3000, invoices: 1, avgTicket: 3000, previousRevenue: 0, changePct: null });
    expect(home).toMatchObject({ revenue: 1000, invoices: 2, avgTicket: 500, previousRevenue: 500, changePct: 100 });
    expect(none.revenue).toBe(250);
    expect(Math.round(view.branches.reduce((s, b) => s + b.share, 0))).toBe(100);
  });

  test('waste is shown as a share of each branch takings, and a branch without sales has no ratio', () => {
    const variant = variantsRepo.create({ productId: productsRepo.create({ name: 'خس', categoryId: null, description: '' }), purchasePrice: 10, sellingPrice: 20, stockQuantity: 0, lowStockThreshold: 1 });
    const [main, second] = inventoryRepo.getBranches().map((b) => b.id);
    const warehouseOf = (branchId) => mockDb.prepare('SELECT id FROM warehouses WHERE branch_id = ?').get(branchId).id;
    const waste = (branchId, quantity, daysAgo) => mockDb.prepare("INSERT INTO waste_log (variant_id, warehouse_id, quantity, unit_cost, reason, created_at) VALUES (?, ?, ?, 10, 'spoiled', ?)")
      .run(variant, warehouseOf(branchId), quantity, `${dayStr(daysAgo)} 12:00:00`);
    waste(main, 5, 2);     // 50 of 1000 = 5%
    waste(second, 3, 4);   // 30 of 3000 = 1%
    waste(main, 100, 90);  // far outside the 30 days: not counted

    const byName = Object.fromEntries(getBranchComparison({ now: NOW }).branches.map((b) => [b.name, b]));
    expect(byName['الفرع الرئيسي']).toMatchObject({ wasteCost: 50, wastePct: 5 });
    expect(byName['فرع المعادي']).toMatchObject({ wasteCost: 30, wastePct: 1 });
    expect(byName['غير محدد الفرع']).toMatchObject({ wasteCost: 0, wastePct: 0 });

    mockDb.exec('DELETE FROM sales');
    expect(getBranchComparison({ now: NOW }).branches.every((b) => b.wastePct === null)).toBe(true);
  });

  test('a cashier is refused', () => {
    login('cashier', 'cash123');
    try { expect(() => getBranchComparison({ now: NOW })).toThrow(); } finally { login('admin', 'admin123'); }
  });
});

describe('morning digest notification', () => {
  beforeEach(() => { notifications.notify.mockClear(); });

  test('stays quiet before 8, then tells each admin once a day with a link to the recommendations', () => {
    expect(notifyMorningDigest(new Date(2026, 11, 3, 7, 30))).toBeNull();
    expect(notifications.notify).not.toHaveBeenCalled();

    sale(1, 1234); // yesterday's takings (relative to the fixed clock)
    expect(notifyMorningDigest(new Date(2026, 11, 3, 9, 0))).toBe(1);
    expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: admin.id ?? usersRepo.getByUsername('admin').id, linkPage: 'recommendations', title: 'ملخص الصبح جاهز',
    }));
    expect(notifications.notify.mock.calls[0][0].message).toMatch(/مبيعات امبارح/);

    expect(notifyMorningDigest(new Date(2026, 11, 3, 15, 0))).toBeNull(); // already told today
    expect(notifyMorningDigest(new Date(2026, 11, 4, 9, 0))).toBe(1);    // and again tomorrow
  });

  test('the owner can switch it off', () => {
    settings.set('morning_digest_enabled', '0');
    expect(notifyMorningDigest(new Date(2026, 11, 5, 9, 0))).toBeNull();
    settings.set('morning_digest_enabled', '1');
    expect(notifyMorningDigest(new Date(2026, 11, 5, 9, 0))).toBe(1);
  });

  describe('settings', () => {
    test('on at 8 by default, remembers the last day it was raised, and changes are saved', () => {
      mockDb.prepare("DELETE FROM settings WHERE key LIKE 'morning_digest%'").run();
      expect(getDigestSettings()).toEqual({ enabled: true, hour: 8, lastSentOn: null });
      expect(setDigestSettings({ enabled: true, hour: 10 })).toEqual({ enabled: true, hour: 10, lastSentOn: null });
      expect(notifyMorningDigest(new Date(2026, 11, 6, 9, 0))).toBeNull(); // before the chosen hour
      expect(notifyMorningDigest(new Date(2026, 11, 6, 10, 0))).toBe(1);
      expect(getDigestSettings().lastSentOn).toBe('2026-12-06');
    });

    test('turning it off is saved and stops the notification', () => {
      setDigestSettings({ enabled: false, hour: 8 });
      expect(getDigestSettings().enabled).toBe(false);
      expect(notifyMorningDigest(new Date(2026, 11, 7, 9, 0))).toBeNull();
      setDigestSettings({ enabled: true, hour: 8 });
    });

    test('bad values are refused and change nothing', () => {
      setDigestSettings({ enabled: true, hour: 9 });
      for (const bad of [{ enabled: 'yes', hour: 9 }, { enabled: true, hour: 5 }, { enabled: true, hour: 13 }, { enabled: true, hour: 8.5 }, { enabled: true, hour: 'x' }, {}, undefined]) {
        expect(() => setDigestSettings(bad)).toThrow();
      }
      expect(getDigestSettings()).toMatchObject({ enabled: true, hour: 9 });
    });

    test('a cashier can neither read nor change it', () => {
      login('cashier', 'cash123');
      try {
        expect(() => getDigestSettings()).toThrow();
        expect(() => setDigestSettings({ enabled: false, hour: 8 })).toThrow();
      } finally { login('admin', 'admin123'); }
    });
  });
});
