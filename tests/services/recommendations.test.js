// Smart recommendations on a real schema: dismiss / snooze / ordering from a card, one purchase
// draft per supplier built from server data, and the monthly saving figure (kept modest on purpose).
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const mockDb = new Database(':memory:');
mockDb.pragma('foreign_keys = ON');

jest.mock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn() }));

const authService = require('../../electron/services/auth.service');
const recs = require('../../electron/services/recommendations.service');
const variantsRepo = require('../../electron/repositories/productVariants.repository');
const productsRepo = require('../../electron/repositories/products.repository');
const usersRepo = require('../../electron/repositories/users.repository');
const inventoryRepo = require('../../electron/repositories/inventory.repository');
const { ensureRecommendations } = require('../../electron/database/migrations/recommendations');
const { InsightEngine } = require('../../electron/services/intelligence/insights/InsightEngine');
const { makeInsight } = require('../../electron/services/intelligence/insights/insightContract');

const DAY = 86400000;
const rows = (sql, ...args) => mockDb.prepare(sql).all(...args);

function makeVariant(name, { cost, price }) {
  const productId = productsRepo.create({ name, categoryId: null, description: '' });
  const variantId = variantsRepo.create({ productId, purchasePrice: cost, sellingPrice: price, stockQuantity: 0, lowStockThreshold: 1 });
  inventoryRepo.initializeVariantStock(inventoryRepo.getDefaultWarehouseId(), variantId, 0);
  return variantId;
}

function boughtFrom(supplierId, variantId, price) {
  const purchaseId = mockDb.prepare(`INSERT INTO purchases (supplier_id, invoice_number, total_amount, remaining_amount, payment_status)
    VALUES (?, 'OLD', ?, ?, 'unpaid')`).run(supplierId, price, price).lastInsertRowid;
  mockDb.prepare('INSERT INTO purchase_items (purchase_id, variant_id, product_name, quantity, purchase_price) VALUES (?, ?, ?, 1, ?)')
    .run(purchaseId, variantId, 'x', price);
}

let supplierA; let supplierB; let meat; let bun; let juice;

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf-8'));
  inventoryRepo.createBranch({ name: 'الفرع الرئيسي' });
  const bcrypt = require('bcryptjs');
  usersRepo.create({ username: 'admin', passwordHash: bcrypt.hashSync('admin123', 4), role: 'admin', forcePasswordChange: false });
  authService.login('admin', 'admin123');
  supplierA = mockDb.prepare("INSERT INTO suppliers (name, phone) VALUES ('الأمين للحوم', '01000000001')").run().lastInsertRowid;
  supplierB = mockDb.prepare("INSERT INTO suppliers (name, phone) VALUES ('مخبز النور', '')").run().lastInsertRowid;
  meat = makeVariant('لحمة', { cost: 100, price: 150 });
  bun = makeVariant('عيش', { cost: 2, price: 4 });
  juice = makeVariant('عصير', { cost: 6, price: 20 });
  boughtFrom(supplierA, meat, 95);
  boughtFrom(supplierB, bun, 2);
});

afterAll(() => { console.log.mockRestore(); mockDb.close(); });
beforeEach(() => { mockDb.exec('DELETE FROM insight_actions'); });

test('the migration can run again on an existing database without harm', () => {
  expect(() => { ensureRecommendations(mockDb); ensureRecommendations(mockDb); }).not.toThrow();
});

describe('dismiss and snooze', () => {
  test('a dismissed card stays hidden for a month, then may come back', () => {
    recs.dismissInsight({ insightId: 'stockout:1', kind: 'stockout' });
    const now = new Date();
    expect(recs.hiddenInsightIds({ now })).toContain('stockout:1');
    expect(recs.hiddenInsightIds({ now: new Date(now.getTime() + 29 * DAY) })).toContain('stockout:1');
    expect(recs.hiddenInsightIds({ now: new Date(now.getTime() + 31 * DAY) })).not.toContain('stockout:1');
  });

  test('a snoozed card comes back when the snooze ends, and the default is a week', () => {
    const now = new Date();
    const { until } = recs.snoozeInsight({ insightId: 'cashflow-deficit' }, { now });
    expect(new Date(until).getTime() - now.getTime()).toBe(7 * DAY);
    expect(recs.hiddenInsightIds({ now: new Date(now.getTime() + 6 * DAY) })).toContain('cashflow-deficit');
    expect(recs.hiddenInsightIds({ now: new Date(now.getTime() + 8 * DAY) })).not.toContain('cashflow-deficit');
  });

  test('bad input is refused and nothing is saved', () => {
    expect(() => recs.dismissInsight({ insightId: '   ' })).toThrow('رقم التوصية غير صالح');
    expect(() => recs.dismissInsight({ insightId: 'x'.repeat(121) })).toThrow('رقم التوصية غير صالح');
    for (const days of [0, 31, 1.5, 'abc']) expect(() => recs.snoozeInsight({ insightId: 'a', days })).toThrow('مدة التأجيل غير صالحة');
    expect(rows('SELECT * FROM insight_actions')).toHaveLength(0);
  });

  test('the engine drops hidden cards before the limit, so the list stays full', () => {
    const mk = (id) => makeInsight({ id, sector: 's', kind: 'k', severity: 'info', title: id, why: 'w', impactEGP: 10, confidence: 0.9 });
    const engine = new InsightEngine({ db: {}, packs: [], common: { run: () => ({ insights: [mk('a'), mk('b'), mk('c')], failed: 0 }) } });
    const result = engine.run('s', { limit: 2, exclude: ['a'] });
    expect(result.insights.map((i) => i.id).sort()).toEqual(['b', 'c']);
    expect(result.summary.count).toBe(2);
  });
});

describe('ordering from a card', () => {
  test('one draft per supplier, with names and prices read on the server', () => {
    const res = recs.createPurchaseDrafts({ items: [{ variantId: meat, quantity: 10 }, { variantId: bun, quantity: 20 }, { variantId: meat, quantity: 5 }] });
    expect(res.drafts).toHaveLength(2);
    const a = res.drafts.find((d) => d.supplierId === supplierA);
    const b = res.drafts.find((d) => d.supplierId === supplierB);
    expect(a).toMatchObject({ supplierName: 'الأمين للحوم', supplierPhone: '01000000001', itemsCount: 1, totalAmount: 1500 }); // 15 x 100, same item twice is merged
    expect(b).toMatchObject({ itemsCount: 1, totalAmount: 40 });
    expect(a.whatsappText).toContain('لحمة × 15');
    expect(a.invoiceNumber).not.toBe(b.invoiceNumber);
    expect(res.totalAmount).toBe(1540);
    const saved = rows('SELECT payment_status, total_amount FROM purchases WHERE id = ?', a.purchaseId)[0];
    expect(saved).toEqual({ payment_status: 'unpaid', total_amount: 1500 });
  });

  test('an item never bought before goes to the first supplier instead of failing', () => {
    const res = recs.createPurchaseDrafts({ items: [{ variantId: juice, quantity: 3 }] });
    expect(res.drafts).toHaveLength(1);
    expect(res.drafts[0].supplierId).toBe(supplierA);
  });

  test('bad input is refused before anything is written', () => {
    const before = rows('SELECT COUNT(*) AS n FROM purchases')[0].n;
    for (const items of [undefined, [], [{ variantId: 0, quantity: 1 }], [{ variantId: meat, quantity: 0 }], [{ variantId: meat, quantity: -2 }], [{ variantId: 99999, quantity: 1 }]]) {
      expect(() => recs.createPurchaseDrafts({ items })).toThrow();
    }
    // a good line next to a bad one must not leave a half-made order
    expect(() => recs.createPurchaseDrafts({ items: [{ variantId: meat, quantity: 1 }, { variantId: 99999, quantity: 1 }] })).toThrow('الصنف غير موجود');
    expect(rows('SELECT COUNT(*) AS n FROM purchases')[0].n).toBe(before);
  });

  test('ordering from a card counts a saving once, and the card rests for a few days', () => {
    const order = () => recs.createPurchaseDrafts({ items: [{ variantId: meat, quantity: 10 }], insightId: 'stockout:1', impactEGP: 1000, confidence: 0.9 });
    expect(order().savedEGP).toBe(900);
    expect(order().savedEGP).toBe(0); // ordering again for the same card is not a second saving
    const acted = rows("SELECT saved_egp, saving_type, ref_type FROM insight_actions WHERE action = 'acted' ORDER BY id");
    expect(acted).toEqual([
      { saved_egp: 900, saving_type: 'stockout', ref_type: 'purchase' },
      { saved_egp: 0, saving_type: null, ref_type: 'purchase' },
    ]);
    const now = new Date();
    expect(recs.hiddenInsightIds({ now })).toContain('stockout:1');
    expect(recs.hiddenInsightIds({ now: new Date(now.getTime() + 4 * DAY) })).not.toContain('stockout:1');
  });

  test('impact and confidence from the screen are clamped, never trusted', () => {
    const res = recs.createPurchaseDrafts({ items: [{ variantId: meat, quantity: 1 }], insightId: 'stockout:2', impactEGP: 1e12, confidence: 5 });
    expect(res.savedEGP).toBe(10000000);
  });
});

describe('monthly saving', () => {
  const NOW = new Date(2026, 11, 15, 12, 0, 0); // 15 Dec 2026
  const addWaste = (day, cost) => mockDb.prepare(`INSERT INTO waste_log (variant_id, warehouse_id, quantity, unit_cost, reason, created_at)
    VALUES (?, ?, 1, ?, 'spoiled', ?)`).run(meat, inventoryRepo.getDefaultWarehouseId(), cost, `${day} 12:00:00`);
  const addActed = (day, saved) => mockDb.prepare(`INSERT INTO insight_actions (insight_id, kind, action, saved_egp, saving_type, created_at)
    VALUES ('x', 'stockout', 'acted', ?, 'stockout', ?)`).run(saved, `${day} 12:00:00`);

  beforeEach(() => { mockDb.exec('DELETE FROM waste_log'); });

  test('nothing to show before the first action: a plain zero, no made-up figure', () => {
    expect(recs.getMonthlySavings({ now: NOW })).toMatchObject({ month: '2026-12', total: 0, parts: [], changePct: null, estimate: true });
  });

  test('waste counts only the part below the shop\'s own recent daily average', () => {
    addWaste('2026-10-10', 910); // Sep+Oct+Nov = 91 days -> 10 per day
    addWaste('2026-12-05', 30); // 15 days elapsed -> 2 per day
    const s = recs.getMonthlySavings({ now: NOW });
    expect(s.parts).toEqual([{ key: 'waste', value: 120 }]); // (10 - 2) x 15
    expect(s.total).toBe(120);
  });

  test('waste that went up, or no earlier waste to compare with, saves nothing', () => {
    addWaste('2026-12-05', 500);
    expect(recs.getMonthlySavings({ now: NOW }).total).toBe(0); // no history

    addWaste('2026-10-10', 91); // 1 per day before, 500 over 15 days now
    expect(recs.getMonthlySavings({ now: NOW }).total).toBe(0);
  });

  test('a month with no waste entries at all is not counted as a saving (waste may simply not be logged)', () => {
    addWaste('2026-10-10', 910);
    expect(recs.getMonthlySavings({ now: NOW }).total).toBe(0);
  });

  test('orders placed from cards add up, and the change against last month is reported', () => {
    addActed('2026-11-20', 100);
    addActed('2026-12-02', 100);
    addActed('2026-12-10', 50);
    const s = recs.getMonthlySavings({ now: NOW });
    expect(s.parts).toEqual([{ key: 'stockout', value: 150 }]);
    expect(s.previousTotal).toBe(100);
    expect(s.changePct).toBe(50);
  });
});
