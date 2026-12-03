// Branch against branch over the last 30 days and the 30 before (takings), and the cost of waste as a share of takings,
// from the data on this database. It only shows branches that live here (a branch syncing from elsewhere isn't included until its sales arrive).
const { db } = require('../database/db');
const { requireAdmin } = require('./auth.service');
const inventoryRepo = require('../repositories/inventory.repository');
const { dayKey, addDays } = require('./intelligence/insights/demandModel');

const PERIOD_DAYS = 30;
const round1 = (n) => Math.round(n * 10) / 10;

const totalsByBranch = (from, to) => new Map(db.prepare(`
  SELECT branch_id, SUM(total_amount) AS revenue, COUNT(*) AS invoices FROM sales
  WHERE date(created_at, 'localtime') >= ? AND date(created_at, 'localtime') <= ? GROUP BY branch_id
`).all(from, to).map((r) => [r.branch_id, { revenue: Number(r.revenue || 0), invoices: r.invoices }]));

// Waste cost per branch, through the warehouse each entry was logged in.
const wasteByBranch = (from, to) => new Map(db.prepare(`
  SELECT w.branch_id, SUM(wl.quantity * wl.unit_cost) AS cost FROM waste_log wl JOIN warehouses w ON w.id = wl.warehouse_id
  WHERE date(wl.created_at, 'localtime') >= ? AND date(wl.created_at, 'localtime') <= ? GROUP BY w.branch_id
`).all(from, to).map((r) => [r.branch_id, Number(r.cost || 0)]));

function getBranchComparison({ now = new Date() } = {}) {
  requireAdmin();
  const branches = inventoryRepo.getBranches().filter((b) => b.is_active);
  if (branches.length < 2) return { ready: false, branches: branches.length };

  const today = dayKey(now);
  const start = dayKey(addDays(now, -(PERIOD_DAYS - 1)));
  const current = totalsByBranch(start, today);
  const waste = wasteByBranch(start, today);
  const previous = totalsByBranch(dayKey(addDays(now, -(2 * PERIOD_DAYS - 1))), dayKey(addDays(now, -PERIOD_DAYS)));

  const list = branches.map((b) => ({ id: b.id, name: b.name }));
  if ((current.get(null)?.revenue || 0) > 0 || (previous.get(null)?.revenue || 0) > 0) list.push({ id: null, name: 'غير محدد الفرع' });

  const total = list.reduce((s, b) => s + (current.get(b.id)?.revenue || 0), 0);
  const rows = list.map((b) => {
    const now30 = current.get(b.id) || { revenue: 0, invoices: 0 };
    const before = previous.get(b.id)?.revenue || 0;
    const wasteCost = waste.get(b.id) || 0;
    return {
      id: b.id,
      name: b.name,
      revenue: Math.round(now30.revenue),
      invoices: now30.invoices,
      avgTicket: now30.invoices ? Math.round(now30.revenue / now30.invoices) : 0,
      share: total > 0 ? round1((now30.revenue / total) * 100) : 0,
      wasteCost: Math.round(wasteCost),
      wastePct: now30.revenue > 0 ? round1((wasteCost / now30.revenue) * 100) : null, // no sales, no ratio
      previousRevenue: Math.round(before),
      changePct: before > 0 ? round1(((now30.revenue - before) / before) * 100) : null, // no base, no percentage
    };
  }).sort((a, b) => b.revenue - a.revenue);

  return { ready: true, periodDays: PERIOD_DAYS, total: Math.round(total), branches: rows };
}

module.exports = { getBranchComparison };
