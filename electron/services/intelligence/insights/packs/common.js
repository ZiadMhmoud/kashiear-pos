const { SectorPack } = require('../SectorPack');
const { fmt, median, mad } = require('../stats');
const { dayKey, addDays } = require('../demandModel');

const SECTOR = 'all';
const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const FORECAST_DAYS = 30;
const DEFAULT_PAYABLE_DAYS = 14; // purchases with no due date are assumed due two weeks after they were booked
const money = (n) => Math.round(n).toLocaleString('ar-EG');

function dailyRevenue(ctx) {
  return ctx.memo('dailyRevenue', () => ctx.db.prepare(`
    SELECT date(created_at, 'localtime') AS d, SUM(total_amount) AS revenue,
           SUM(CASE WHEN payment_method = 'credit' THEN 0 ELSE total_amount END) AS cash_in, COUNT(*) AS n
    FROM sales WHERE date(created_at, 'localtime') >= ? GROUP BY d
  `).all(dayKey(addDays(ctx.now, -56))));
}

// Yesterday against the same weekday in the weeks before, with a robust (median/MAD) spread so one odd week does not move the bar.
function salesAnomaly(ctx) {
  const rows = dailyRevenue(ctx);
  const day = addDays(ctx.now, -1);
  const key = dayKey(day);
  const same = rows.filter((r) => r.d !== key && new Date(`${r.d}T00:00:00`).getDay() === day.getDay()).map((r) => Number(r.revenue));
  const y = rows.find((r) => r.d === key);
  if (same.length < 4) return [];
  const actual = y ? Number(y.revenue) : 0;
  const base = median(same);
  const spread = Math.max(mad(same) * 1.4826, base * 0.1);
  const z = (actual - base) / spread;
  if (Math.abs(z) < 3 || base <= 0 || (actual > base * 0.6 && actual < base * 1.6)) return [];
  const drop = actual < base;
  return [{
    id: `sales-anomaly:${key}`, sector: SECTOR, kind: 'sales_anomaly', severity: drop ? 'warning' : 'info',
    title: `مبيعات أمس ${drop ? 'أقل بكتير' : 'أعلى بكتير'} من المعتاد`,
    why: `أمس (${DAYS_AR[day.getDay()]}) اتباع ${money(actual)} مقابل معتاد ${money(base)} لنفس اليوم في آخر ${same.length} أسابيع (${Math.abs(Math.round(((actual - base) / base) * 100))}% ${drop ? 'أقل' : 'أكتر'}). ${drop ? 'راجع لو فيه توقف في الكاشير أو أصناف خلصت أو إغلاق جزئي.' : 'شوف إيه اللي نجح عشان تكرره.'}`,
    impactEGP: Math.abs(actual - base), confidence: Math.min(1, same.length / 6),
    action: { page: 'reports', label: 'افتح التقارير' }, data: { date: key, revenue: Math.round(actual), expected: Math.round(base), zScore: fmt(z) },
  }];
}

// Discount rate per cashier over 4 weeks against everyone else's rate.
function discountAnomaly(ctx) {
  const rows = ctx.db.prepare(`
    SELECT s.user_id, COALESCE(u.full_name, u.username, 'كاشير ' || s.user_id) AS name, COUNT(*) AS n,
           SUM(s.discount) AS discount, SUM(s.total_amount + s.discount) AS gross,
           SUM(CASE WHEN s.discount > 0.3 * (s.total_amount + s.discount) THEN 1 ELSE 0 END) AS heavy
    FROM sales s LEFT JOIN users u ON u.id = s.user_id
    WHERE date(s.created_at, 'localtime') >= ? AND s.user_id IS NOT NULL GROUP BY s.user_id
  `).all(dayKey(addDays(ctx.now, -28)));
  const totalD = rows.reduce((s, r) => s + Number(r.discount), 0);
  const totalG = rows.reduce((s, r) => s + Number(r.gross), 0);
  const out = [];
  for (const r of rows) {
    const gross = Number(r.gross);
    if (r.n < 20 || gross <= 0) continue;
    const rate = Number(r.discount) / gross;
    const othersG = totalG - gross;
    const others = othersG > 0 ? (totalD - Number(r.discount)) / othersG : 0;
    if (rate < Math.max(0.08, others * 2)) continue;
    out.push({
      id: `discount-anomaly:${r.user_id}`, sector: SECTOR, kind: 'discount_anomaly', severity: rate >= others * 3 && rate >= 0.12 ? 'warning' : 'info',
      title: `${r.name}: خصوماته أعلى من باقي الكاشيرات`,
      why: `خصم ${fmt(rate * 100)}% من قيمة مبيعاته في آخر 4 أسابيع مقابل ${fmt(others * 100)}% لغيره${r.heavy > 0 ? `، منهم ${r.heavy} فاتورة خصمها أكتر من 30%` : ''}. راجع الفواتير دي وصلاحية الخصم.`,
      impactEGP: Math.max(0, (rate - others) * gross), confidence: Math.min(1, r.n / 60),
      action: { page: 'reports', label: 'افتح التقارير' }, data: { userId: r.user_id, discountPct: fmt(rate * 100), othersPct: fmt(others * 100), heavyInvoices: Number(r.heavy), invoices: Number(r.n) },
    });
  }
  return out;
}

// 30-day cash balance: weekday-aware cash-in (credit sales are not cash), collections from customers, average expenses,
// and supplier bills on their due dates. Starts from the last shift's cash, so it is an estimate, not the bank balance.
function cashFlow(ctx) {
  const rows = dailyRevenue(ctx).filter((r) => Number(r.cash_in) > 0);
  if (rows.length < 14) return [];
  const byDow = Array.from({ length: 7 }, () => []);
  for (const r of rows) byDow[new Date(`${r.d}T00:00:00`).getDay()].push(Number(r.cash_in));
  const inflow = byDow.map((xs) => (xs.length >= 2 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)); // a weekday the shop never trades stays 0
  const since = dayKey(addDays(ctx.now, -56));
  const sum = (sql) => Number(ctx.db.prepare(sql).all(since)[0]?.total || 0);
  const openDays = rows.length;
  const expenses = sum("SELECT SUM(amount) AS total FROM shift_expenses WHERE date(created_at, 'localtime') >= ?") / openDays;
  const collections = sum("SELECT SUM(amount) AS total FROM customer_payments WHERE date(payment_date, 'localtime') >= ?") / openDays;
  const cash0 = Number(ctx.db.prepare('SELECT COALESCE(actual_cash, expected_cash, opening_cash, 0) AS cash FROM shifts ORDER BY id DESC LIMIT 1').all()[0]?.cash || 0);

  const payables = new Map();
  for (const p of ctx.db.prepare("SELECT id, invoice_number, remaining_amount, due_date, created_at FROM purchases WHERE remaining_amount > 0 AND payment_status != 'paid'").all()) {
    const due = p.due_date ? new Date(`${String(p.due_date).slice(0, 10)}T00:00:00`) : addDays(new Date(`${String(p.created_at).slice(0, 10)}T00:00:00`), DEFAULT_PAYABLE_DAYS);
    const off = Math.max(1, Math.round((due - new Date(ctx.now.getFullYear(), ctx.now.getMonth(), ctx.now.getDate())) / 86400000));
    const e = payables.get(off) || { total: 0, biggest: 0, invoice: '' };
    e.total += Number(p.remaining_amount);
    if (Number(p.remaining_amount) > e.biggest) { e.biggest = Number(p.remaining_amount); e.invoice = p.invoice_number || `#${p.id}`; }
    payables.set(off, e);
  }

  let balance = cash0;
  let low = { day: 0, balance: cash0 };
  let negative = null;
  for (let d = 1; d <= FORECAST_DAYS; d += 1) {
    const dow = addDays(ctx.now, d).getDay();
    const open = inflow[dow] > 0;
    balance += (open ? inflow[dow] + collections - expenses : 0) - (payables.get(d)?.total || 0);
    if (balance < low.balance) low = { day: d, balance };
    if (balance < 0 && !negative) negative = { day: d, balance, bill: payables.get(d) };
  }
  if (!negative) return [];
  const date = dayKey(addDays(ctx.now, negative.day));
  return [{
    id: 'cashflow-deficit', sector: SECTOR, kind: 'cash_flow', severity: negative.day <= 10 ? 'critical' : 'warning',
    title: `توقع عجز سيولة بعد ${negative.day} يوم (${date})`,
    why: `الرصيد التقديري ${money(cash0)} الآن، ومع مدخلات الكاش المعتادة لكل يوم أسبوع والمصروفات (~${money(expenses)} في يوم الشغل) وفواتير الموردين المستحقة هيوصل لـ ${money(negative.balance)} في ${date}${negative.bill ? ` (أكبر فاتورة ${negative.bill.invoice}: ${money(negative.bill.biggest)})` : ''}. أقل رصيد متوقع ${money(low.balance)}. أجّل دفعة أو سرّع تحصيل الآجل. التقدير بيبدأ من رصيد آخر وردية مش من البنك.`,
    impactEGP: Math.abs(low.balance), confidence: Math.min(1, openDays / 28) * 0.8,
    action: { page: 'suppliers', label: 'افتح الموردين' }, data: { cashNow: Math.round(cash0), deficitDate: date, lowestBalance: Math.round(low.balance), daysUntilDeficit: negative.day },
  }];
}

const PRICE_RISE_MIN_PCT = 5; // smaller moves are noise, not a reason to interrupt the owner
const PRICE_RISE_WARNING_PCT = 15;
const PRICE_WINDOW_DAYS = 120; // an old rise the owner already lived with is not news

// A supplier whose last invoice for an item is dearer than their previous one. Cost of it = the extra per unit
// times the units we expect to buy in a month (from our own sales), so an item we barely sell stays quiet.
function supplierPriceRise(ctx) {
  const rows = ctx.db.prepare(`
    WITH price_rise AS (
      SELECT pi.variant_id, p.supplier_id, pi.purchase_price AS price,
             ROW_NUMBER() OVER (PARTITION BY pi.variant_id, p.supplier_id ORDER BY p.created_at DESC, p.id DESC) AS rn
      FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id
      WHERE pi.variant_id IS NOT NULL AND pi.purchase_price > 0 AND date(p.created_at, 'localtime') >= ?
    )
    SELECT a.variant_id, a.supplier_id, a.price AS last_price, b.price AS previous_price, s.name AS supplier_name
    FROM price_rise a
    JOIN price_rise b ON b.variant_id = a.variant_id AND b.supplier_id = a.supplier_id AND b.rn = 2
    JOIN suppliers s ON s.id = a.supplier_id
    WHERE a.rn = 1
  `).all(dayKey(addDays(ctx.now, -PRICE_WINDOW_DAYS)));

  const out = [];
  for (const r of rows) {
    const pct = ((r.last_price - r.previous_price) / r.previous_price) * 100;
    if (pct < PRICE_RISE_MIN_PCT) continue;
    const v = ctx.catalogById.get(r.variant_id);
    const m = ctx.models.get(r.variant_id);
    if (!v || !m || !(m.base > 0)) continue;
    const monthlyUnits = m.base * 30;
    const name = [v.product_name, v.size, v.color].filter(Boolean).join(' - ');
    out.push({
      id: `price-rise:${r.variant_id}:${r.supplier_id}`,
      sector: SECTOR,
      kind: 'supplier_price_rise',
      severity: pct >= PRICE_RISE_WARNING_PCT ? 'warning' : 'info',
      title: `سعر ${name} زاد ${fmt(pct)}% عند ${r.supplier_name}`,
      why: `آخر فاتورة بـ ${fmt(r.last_price)} بعد ما كانت ${fmt(r.previous_price)}. بتشتري حوالي ${fmt(monthlyUnits)} وحدة في الشهر، فالزيادة بتكلفك تقريبًا ${money((r.last_price - r.previous_price) * monthlyUnits)} شهريًا. قارن بمورد تاني قبل الطلب الجاي.`,
      impactEGP: (r.last_price - r.previous_price) * monthlyUnits,
      confidence: 0.85, // the prices are on invoices we recorded; the monthly volume is the estimate
      action: { page: 'suppliers', label: 'قارن الموردين' },
      data: { variantId: r.variant_id, supplierId: r.supplier_id, previousPrice: fmt(r.previous_price), lastPrice: fmt(r.last_price), changePct: fmt(pct) },
    });
  }
  return out;
}

// Applies to every sector: the engine runs it after the sector's own pack.
class CommonPack extends SectorPack {
  get sector() { return SECTOR; }

  detectors() { return [salesAnomaly, discountAnomaly, cashFlow, supplierPriceRise]; }
}

module.exports = { CommonPack };
