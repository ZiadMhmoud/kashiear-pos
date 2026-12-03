const { daysOfCover, forecastUnits } = require('../demandModel');

const LEAD_DAYS = 3;
const TARGET_COVER_DAYS = 14;
const label = (v) => [v.product_name, v.size, v.color].filter(Boolean).join(' - ');
const fmt = (n) => Number(n.toFixed(1));

// Shared by every stock-based sector. Cost of a stockout = the margin on units we will fail to sell before the restock lands.
function stockoutRisk(ctx, sector) {
  const out = [];
  for (const v of ctx.catalog) {
    const m = ctx.models.get(v.variant_id);
    if (!m || m.base < 0.05) continue;
    const cover = daysOfCover(m, v.stock, ctx.now);
    const safetyDays = Math.min(5, Math.max(1, 1.65 * m.cv * Math.sqrt(LEAD_DAYS)));
    const need = LEAD_DAYS + safetyDays;
    if (cover >= need) continue;

    const margin = Math.max(0, v.selling_price - v.purchase_price);
    const lostUnits = Math.max(0, forecastUnits(m, ctx.now, Math.ceil(LEAD_DAYS)) - v.stock);
    const qty = Math.max(1, Math.ceil(forecastUnits(m, ctx.now, LEAD_DAYS + TARGET_COVER_DAYS) + safetyDays * m.base - v.stock));
    const critical = v.stock <= 0 || (cover < LEAD_DAYS && m.abc === 'A');
    const trendNote = m.trend > 1.25 ? ' والطلب في ارتفاع' : m.trend < 0.75 ? ' والطلب في انخفاض' : '';

    out.push({
      id: `stockout:${v.variant_id}`,
      sector,
      kind: 'stockout',
      severity: critical ? 'critical' : cover < LEAD_DAYS ? 'warning' : 'info',
      title: `${label(v)} هيخلص${v.stock <= 0 ? ' (خلص فعلًا)' : ` خلال ${fmt(cover)} يوم`}`,
      why: `بيتباع حوالي ${fmt(m.base)} في اليوم${trendNote}، والتوريد بياخد ~${LEAD_DAYS} أيام.${m.abc === 'A' ? ' الصنف من الأصناف الأعلى مبيعًا.' : ''} اطلب حوالي ${qty} لتغطية ${TARGET_COVER_DAYS} يوم.`,
      impactEGP: Math.max(lostUnits, m.base) * margin,
      confidence: m.confidence,
      action: { page: 'suppliers', label: 'اعمل أمر شراء', kind: 'createPurchase', payload: { items: [{ variantId: v.variant_id, quantity: qty }] } },
      data: { variantId: v.variant_id, stock: v.stock, dailyDemand: fmt(m.base), coverDays: Number.isFinite(cover) ? fmt(cover) : null, suggestedQty: qty, abc: m.abc },
    });
  }
  return out;
}

module.exports = { stockoutRisk, label };
