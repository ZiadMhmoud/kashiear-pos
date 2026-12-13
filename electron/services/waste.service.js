// Waste log for restaurants: food thrown away, with a reason. Logging it takes the
// stock out (a dish with a recipe takes its ingredients, like selling it does) and
// keeps the cost at that moment. Reading the report is admin-only: it holds costs.
const { db } = require('../database/db');
const { transactionOf } = require('../database/transaction');
const inventoryRepo = require('../repositories/inventory.repository');
const recipesRepo = require('../repositories/recipes.repository');
const variantsRepo = require('../repositories/productVariants.repository');
const productsCache = require('./products.cache');
const { requireAuth, requireAdmin, hasGrantedPermission } = require('./auth.service');
const { resolveRange } = require('./foodCost.service');

const REASONS = {
  spoiled: 'تالف / فاسد',
  expired: 'منتهي الصلاحية',
  prep_error: 'خطأ تحضير',
  dropped: 'وقع أو اتكسر',
  returned: 'رجّعه الزبون',
  staff_meal: 'وجبة موظفين',
  other: 'أخرى',
};
const MAX_QUANTITY = 100000;
const RECENT_LIMIT = 50;

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;

function getReasons() {
  return Object.entries(REASONS).map(([key, label]) => ({ key, label }));
}

function recordWaste(data) {
  const session = requireAuth();
  if (session.role !== 'admin' && !hasGrantedPermission('inventory.adjust')) throw new Error('تسجيل الهالك يحتاج صلاحية تعديل المخزون');
  const variantId = Number(data?.variantId);
  if (!Number.isSafeInteger(variantId) || variantId <= 0) throw new Error('الصنف غير صالح');
  const variant = variantsRepo.getById(variantId);
  if (!variant) throw new Error('الصنف غير موجود');
  const quantity = Number(data?.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_QUANTITY || Math.round(quantity * 1000) !== quantity * 1000) {
    throw new Error('كمية الهالك غير صالحة');
  }
  const reason = String(data?.reason ?? '');
  if (!REASONS[reason]) throw new Error('سبب الهالك غير صالح');
  const notes = String(data?.notes ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (reason === 'other' && !notes) throw new Error('اكتب سبب الهالك عند اختيار «أخرى»');
  const warehouseId = inventoryRepo.getDefaultWarehouseId();
  if (!warehouseId) throw new Error('مفيش مخزن متحدد');

  // What leaves the shelf: a recipe's ingredients, or the item itself.
  const recipe = recipesRepo.getRecipe(variantId);
  const lines = recipe.length
    ? recipe.map((ing) => ({ variantId: ing.ingredient_variant_id, quantity: ing.quantity * quantity }))
    : [{ variantId, quantity }];
  const unitCost = recipe.length
    ? round4(recipe.reduce((sum, ing) => sum + (Number(ing.purchase_price) || 0) * ing.quantity, 0))
    : round4(Number(variant.purchase_price) || 0);

  const label = REASONS[reason];
  const wasteId = transactionOf(db).wrap(() => {
    const id = db.prepare(`INSERT INTO waste_log (variant_id, warehouse_id, quantity, unit_cost, reason, notes, user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(variantId, warehouseId, quantity, unitCost, reason, notes || null, session.id).lastInsertRowid;
    for (const line of lines) {
      inventoryRepo.applyStockChange({
        warehouseId, variantId: line.variantId, delta: -round4(line.quantity), movementType: 'adjustment',
        referenceType: 'waste', referenceId: Number(id), userId: session.id, notes: notes ? `هالك: ${label} - ${notes}` : `هالك: ${label}`,
      });
    }
    return Number(id);
  })();
  productsCache.invalidate();
  try {
    require('./audit.service').logAction({
      actionType: 'waste_logged', title: `تسجيل هالك (${label})`, details: `${quantity} × صنف #${variantId}${notes ? ` - ${notes}` : ''}`,
      amount: round2(unitCost * quantity), severity: 'warning',
    });
  } catch { /* an audit failure never undoes waste that already left the stock */ }
  return { id: wasteId, cost: round2(unitCost * quantity) };
}

function getWasteReport(range) {
  requireAdmin();
  const { startDate, endDate } = resolveRange(range);
  const where = "date(w.created_at) BETWEEN ? AND ?";
  const label = (r) => [r.productName, r.size].filter(Boolean).join(' - ');
  const entries = db.prepare(`
    SELECT w.id, w.variant_id AS variantId, p.name AS productName, pv.size, w.quantity, w.unit_cost AS unitCost, w.reason, w.notes,
           w.created_at AS createdAt, u.username AS userName
    FROM waste_log w
    JOIN product_variants pv ON pv.id = w.variant_id
    JOIN products p ON p.id = pv.product_id
    LEFT JOIN users u ON u.id = w.user_id
    WHERE ${where} ORDER BY w.id DESC LIMIT ${RECENT_LIMIT}
  `).all(startDate, endDate).map((r) => ({
    id: r.id, variantId: r.variantId, name: label(r), quantity: r.quantity, cost: round2(r.quantity * r.unitCost),
    reason: r.reason, reasonLabel: REASONS[r.reason], notes: r.notes, createdAt: r.createdAt, userName: r.userName,
  }));
  const byReason = db.prepare(`
    SELECT w.reason, COUNT(*) AS entries, SUM(w.quantity * w.unit_cost) AS cost
    FROM waste_log w WHERE ${where} GROUP BY w.reason ORDER BY cost DESC
  `).all(startDate, endDate).map((r) => ({ reason: r.reason, label: REASONS[r.reason], entries: r.entries, cost: round2(r.cost) }));
  const byItem = db.prepare(`
    SELECT w.variant_id AS variantId, p.name AS productName, pv.size, SUM(w.quantity) AS quantity, SUM(w.quantity * w.unit_cost) AS cost
    FROM waste_log w JOIN product_variants pv ON pv.id = w.variant_id JOIN products p ON p.id = pv.product_id
    WHERE ${where} GROUP BY w.variant_id ORDER BY cost DESC, quantity DESC LIMIT 10
  `).all(startDate, endDate).map((r) => ({ variantId: r.variantId, name: label(r), quantity: round4(r.quantity), cost: round2(r.cost) }));
  const total = db.prepare(`SELECT COUNT(*) AS entries, COALESCE(SUM(w.quantity * w.unit_cost), 0) AS cost FROM waste_log w WHERE ${where}`).get(startDate, endDate);
  const revenue = db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS revenue FROM sales s WHERE date(s.created_at) BETWEEN ? AND ?`).get(startDate, endDate).revenue;
  return {
    range: { startDate, endDate },
    summary: { entries: total.entries, cost: round2(total.cost), pctOfSales: revenue > 0 ? round2((total.cost / revenue) * 100) : null },
    byReason, byItem, entries,
  };
}

module.exports = { recordWaste, getWasteReport, getReasons, REASONS };
