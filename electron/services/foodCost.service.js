// Food cost report for restaurants: what each dish costs to make (its recipe at
// today's ingredient prices), its margin, and what it earned in a period. Costs
// are the owner's business, so the report is admin-only.
const { db } = require('../database/db');
const { requireAdmin } = require('./auth.service');

const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;
const TARGET_FOOD_COST = 0.35; // a dish above this share of its price needs a look
const DAY_MS = 86_400_000;

const round2 = (n) => Math.round(n * 100) / 100;
const dateText = (d) => d.toISOString().slice(0, 10);

function resolveRange(range) {
  const valid = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && dateText(new Date(`${v}T00:00:00Z`)) === v;
  if (range?.startDate != null || range?.endDate != null) {
    if (!valid(range.startDate) || !valid(range.endDate) || range.startDate > range.endDate) throw new Error('الفترة غير صالحة');
    const days = Math.round((Date.parse(range.endDate) - Date.parse(range.startDate)) / DAY_MS) + 1;
    if (days > MAX_DAYS) throw new Error('الفترة أطول من سنة');
    return { startDate: range.startDate, endDate: range.endDate };
  }
  const end = new Date();
  return { startDate: dateText(new Date(end.getTime() - (DEFAULT_DAYS - 1) * DAY_MS)), endDate: dateText(end) };
}

function statusOf(item) {
  if (item.hasMissingPrice) return 'missing_price';
  if (item.foodCostPct > TARGET_FOOD_COST * 100) return 'high';
  return 'ok';
}

function getFoodCostReport(range) {
  requireAdmin();
  const { startDate, endDate } = resolveRange(range);

  // Every dish with a recipe, costed from its ingredients' purchase prices today.
  const dishes = db.prepare(`
    SELECT pv.id AS variantId, p.name AS productName, pv.size, pv.selling_price AS price,
           SUM(ri.quantity * ing.purchase_price) AS cost,
           MAX(CASE WHEN ing.purchase_price > 0 THEN 0 ELSE 1 END) AS hasMissingPrice
    FROM recipe_items ri
    JOIN product_variants pv ON pv.id = ri.variant_id
    JOIN products p ON p.id = pv.product_id
    JOIN product_variants ing ON ing.id = ri.ingredient_variant_id
    GROUP BY pv.id
  `).all();

  // Sold in the period, net of returns. unit_cost is the cost at the time of the sale.
  const soldRows = db.prepare(`
    SELECT si.variant_id AS variantId,
           SUM(si.quantity) AS units,
           SUM(si.quantity * si.unit_price) AS revenue,
           SUM(si.quantity * COALESCE(si.unit_cost, 0)) AS cost
    FROM sale_items si JOIN sales s ON s.id = si.sale_id
    WHERE date(s.created_at) BETWEEN ? AND ?
    GROUP BY si.variant_id
  `).all(startDate, endDate);
  const returnedRows = db.prepare(`
    SELECT r.variant_id AS variantId, SUM(r.quantity) AS units
    FROM returns r JOIN sales s ON s.id = r.sale_id
    WHERE date(s.created_at) BETWEEN ? AND ?
    GROUP BY r.variant_id
  `).all(startDate, endDate);
  const sold = new Map(soldRows.map((r) => [r.variantId, r]));
  const returned = new Map(returnedRows.map((r) => [r.variantId, r.units]));

  const items = dishes.map((d) => {
    const cost = round2(d.cost || 0);
    const price = Number(d.price) || 0;
    const margin = round2(price - cost);
    const s = sold.get(d.variantId);
    const units = Math.max((s?.units || 0) - (returned.get(d.variantId) || 0), 0);
    const unitRevenue = s && s.units > 0 ? s.revenue / s.units : price;
    const unitCostSold = s && s.units > 0 ? s.cost / s.units : cost;
    const item = {
      variantId: d.variantId,
      name: [d.productName, d.size].filter(Boolean).join(' - '),
      price,
      cost,
      margin,
      foodCostPct: price > 0 ? round2((cost / price) * 100) : null,
      hasMissingPrice: Boolean(d.hasMissingPrice),
      unitsSold: units,
      revenue: round2(units * unitRevenue),
      profit: round2(units * (unitRevenue - unitCostSold)),
    };
    return { ...item, status: statusOf(item) };
  }).sort((a, b) => b.profit - a.profit || a.name.localeCompare(b.name, 'ar'));

  const priced = items.filter((i) => i.status !== 'missing_price');
  const revenue = round2(priced.reduce((sum, i) => sum + i.revenue, 0));
  const cost = round2(priced.reduce((sum, i) => sum + (i.revenue - i.profit), 0));

  // Dishes sold in the period that have no recipe: their cost is unknown, so they stay out of the numbers above.
  const noRecipe = db.prepare(`
    SELECT pv.id AS variantId, p.name AS productName, pv.size, SUM(si.quantity) AS units
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    JOIN product_variants pv ON pv.id = si.variant_id
    JOIN products p ON p.id = pv.product_id
    WHERE date(s.created_at) BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM recipe_items ri WHERE ri.variant_id = pv.id)
      AND NOT EXISTS (SELECT 1 FROM recipe_items ri WHERE ri.ingredient_variant_id = pv.id)
    GROUP BY pv.id ORDER BY units DESC LIMIT 20
  `).all(startDate, endDate).map((r) => ({ variantId: r.variantId, name: [r.productName, r.size].filter(Boolean).join(' - '), unitsSold: r.units }));

  return {
    range: { startDate, endDate },
    targetFoodCostPct: TARGET_FOOD_COST * 100,
    summary: {
      dishes: items.length,
      highFoodCost: items.filter((i) => i.status === 'high').length,
      missingPrice: items.filter((i) => i.status === 'missing_price').length,
      revenue,
      cost,
      profit: round2(revenue - cost),
      foodCostPct: revenue > 0 ? round2((cost / revenue) * 100) : null,
    },
    items,
    noRecipe,
  };
}

module.exports = { getFoodCostReport, resolveRange, TARGET_FOOD_COST };
