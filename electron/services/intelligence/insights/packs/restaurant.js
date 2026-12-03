const { dayKey, addDays } = require('../demandModel');
const { SectorPack } = require('../SectorPack');
const { buildHourlyIndex, upcomingRush, hourName, pad2, WEEKS } = require('../hourlyLoad');
const { label } = require('./stockoutRisk');

const SECTOR = 'cafe_restaurant';
const WINDOW_DAYS = WEEKS * 7;
const FOOD_COST_TARGET = 0.32;
const FOOD_COST_ALERT = 0.35;
const VOLUME_LOSS = 0.1; // assumed: a price rise loses 10% of that item's volume; stated in the text
const fmt = (n) => Number(n.toFixed(1));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const utc = (s) => Date.parse(`${String(s).replace(' ', 'T')}Z`); // CURRENT_TIMESTAMP columns are UTC

function hourly(ctx) {
  return ctx.memo('hourly', () => {
    const since = dayKey(addDays(ctx.now, -WINDOW_DAYS));
    const rows = ctx.db.prepare(`
      SELECT strftime('%Y-%m-%d %H', created_at, 'localtime') AS h, COUNT(*) AS orders, SUM(total_amount) AS revenue
      FROM sales WHERE date(created_at, 'localtime') >= ? GROUP BY h
    `).all(since);
    return buildHourlyIndex(rows);
  });
}

const upcoming = (ctx) => ctx.memo('upcoming', () => upcomingRush(hourly(ctx), ctx.now));

function rush(ctx) {
  return upcoming(ctx).map((h) => ({
    id: `rush:${dayKey(h.date)}:${h.hour}`,
    sector: SECTOR,
    kind: 'rush_forecast',
    severity: h.ratio >= 2.2 ? 'warning' : 'info',
    title: `ذروة متوقعة ${dayKey(h.date) !== dayKey(ctx.now) ? 'بكرة' : 'النهارده'} الساعة ${hourName(h.hour)}`,
    why: `المتوقع حوالي ${Math.round(h.orders)} طلب في الساعة دي (${fmt(h.ratio)} ضعف الساعة العادية) بناءً على نفس اليوم في آخر ${h.weeks} أسابيع. جهّز التحضير والعمالة قبلها بساعة.`,
    impactEGP: h.revenue,
    confidence: h.confidence,
    action: { page: 'kitchen', label: 'شاشة المطبخ' },
    data: { hour: h.hour, expectedOrders: fmt(h.orders), ratio: fmt(h.ratio) },
  }));
}

// Prep time grows with load. Fit minutes ~ a + b * orders-in-the-hour from the kitchen's own history, then predict the coming rush.
function prepTime(ctx) {
  const rush = upcoming(ctx);
  if (!rush.length) return [];
  const since = dayKey(addDays(ctx.now, -WINDOW_DAYS));
  const rows = ctx.db.prepare(`
    SELECT e.sale_id,
           MIN(CASE WHEN e.to_status = 'preparing' THEN e.created_at END) AS started,
           MIN(CASE WHEN e.to_status = 'ready' THEN e.created_at END) AS ready
    FROM kitchen_status_events e JOIN sales s ON s.id = e.sale_id
    WHERE date(s.created_at, 'localtime') >= ? GROUP BY e.sale_id
  `).all(since);
  const { map } = hourly(ctx);
  const buckets = new Map();
  const all = [];
  for (const r of rows) {
    if (!r.started || !r.ready) continue;
    const min = (utc(r.ready) - utc(r.started)) / 60000;
    if (!(min >= 0.5 && min <= 180)) continue;
    all.push(min);
    const d = new Date(utc(r.ready));
    const key = `${dayKey(d)} ${pad2(d.getHours())}`;
    const b = buckets.get(key) || { sum: 0, n: 0, orders: map.get(key)?.orders || 0 };
    b.sum += min; b.n += 1;
    buckets.set(key, b);
  }
  if (all.length < 20 || buckets.size < 8) return [];

  const pts = [...buckets.values()].map((b) => ({ x: b.orders, y: b.sum / b.n, w: b.n }));
  const W = pts.reduce((s, p) => s + p.w, 0);
  const mx = pts.reduce((s, p) => s + p.w * p.x, 0) / W;
  const my = pts.reduce((s, p) => s + p.w * p.y, 0) / W;
  const varX = pts.reduce((s, p) => s + p.w * (p.x - mx) ** 2, 0);
  const slope = varX > 0 ? Math.max(0, pts.reduce((s, p) => s + p.w * (p.x - mx) * (p.y - my), 0) / varX) : 0;
  const typical = median(all);

  const out = [];
  for (const h of rush) {
    const predicted = my + slope * (h.orders - mx);
    if (predicted < typical * 1.3 || predicted - typical < 3) continue;
    out.push({
      id: `prep:${dayKey(h.date)}:${h.hour}`,
      sector: SECTOR,
      kind: 'prep_time',
      severity: predicted >= typical * 1.8 ? 'warning' : 'info',
      title: `وقت التحضير هيطول الساعة ${hourName(h.hour)}`,
      why: `المعتاد ${fmt(typical)} دقيقة، لكن مع ~${Math.round(h.orders)} طلب في الساعة المطبخ عندك بياخد تقريبًا ${fmt(predicted)} دقيقة (كل طلب زيادة بيضيف ~${fmt(slope)} دقيقة حسب سجلك). زوّد شخص على المحطة الأبطأ أو حضّر الأصناف الأكتر طلبًا مسبقًا.`,
      impactEGP: h.revenue,
      confidence: Math.min(h.confidence, Math.min(1, all.length / 60)),
      action: { page: 'kitchen', label: 'شاشة المطبخ' },
      data: { hour: h.hour, typicalMin: fmt(typical), predictedMin: fmt(predicted), minPerExtraOrder: fmt(slope), samples: all.length },
    });
  }
  return out;
}

function recipeCosts(ctx) {
  return ctx.memo('recipes', () => {
    const rows = ctx.db.prepare(`
      SELECT ri.variant_id, ri.quantity, COALESCE(ing.purchase_price, 0) AS price
      FROM recipe_items ri JOIN product_variants ing ON ing.id = ri.ingredient_variant_id
    `).all();
    const map = new Map();
    for (const r of rows) {
      const e = map.get(r.variant_id) || { cost: 0, missing: false };
      e.cost += Number(r.quantity) * Number(r.price);
      if (!(Number(r.price) > 0)) e.missing = true;
      map.set(r.variant_id, e);
    }
    return map;
  });
}

const roundUpHalf = (p) => Math.ceil(p * 2) / 2;
// Monthly profit change if the price rises by `delta`, assuming VOLUME_LOSS of the volume walks away.
const priceGain = (monthlyUnits, margin, delta) => monthlyUnits * ((1 - VOLUME_LOSS) * (margin + delta) - margin);

function foodCost(ctx) {
  const out = [];
  const missing = [];
  for (const [variantId, r] of recipeCosts(ctx)) {
    const v = ctx.catalogById.get(variantId);
    if (!v || v.selling_price <= 0) continue;
    if (r.missing) { missing.push(label(v)); continue; }
    const pct = r.cost / v.selling_price;
    const m = ctx.models.get(variantId);
    if (pct <= FOOD_COST_ALERT || !m) continue;
    const target = Math.min(roundUpHalf(r.cost / FOOD_COST_TARGET), v.selling_price * 1.15);
    const monthly = (m.units * 30) / WINDOW_DAYS;
    const gain = priceGain(monthly, v.selling_price - r.cost, target - v.selling_price);
    out.push({
      id: `foodcost:${variantId}`,
      sector: SECTOR,
      kind: 'food_cost',
      severity: pct > 0.45 ? 'warning' : 'info',
      title: `${label(v)}: تكلفة الوصفة ${Math.round(pct * 100)}% من السعر`,
      why: `التكلفة ${fmt(r.cost)} من سعر ${fmt(v.selling_price)}، والمعتاد تحت ${Math.round(FOOD_COST_ALERT * 100)}%. رفع السعر إلى ${fmt(target)} (سقف +15%) بافتراض إن ${VOLUME_LOSS * 100}% من مبيعاته هتروح بيزود الربح الشهري حوالي ${Math.round(Math.max(0, gain))}.`,
      impactEGP: Math.max(0, gain),
      confidence: Math.min(1, m.activeDays / 8),
      action: { page: 'products', label: 'عدّل السعر' },
      data: { variantId, recipeCost: fmt(r.cost), foodCostPct: fmt(pct * 100), suggestedPrice: fmt(target) },
    });
  }
  if (missing.length) {
    out.push({
      id: 'foodcost:missing',
      sector: SECTOR,
      kind: 'food_cost',
      severity: 'warning',
      title: `${missing.length} وصفة فيها مكوّن بدون سعر شراء`,
      why: `تكلفة الأصناف دي مش محسوبة صح فمش هنقدر نحكم على ربحيتها: ${missing.slice(0, 3).join('، ')}${missing.length > 3 ? '...' : ''}. سجّل سعر شراء كل مكوّن.`,
      impactEGP: 0,
      confidence: 1,
      action: { page: 'products', label: 'افتح الأصناف' },
      data: { count: missing.length },
    });
  }
  return out;
}

const MENU_MIN_ITEMS = 6; // fewer costed dishes than this and "average" means nothing
const MENU_MIN_UNITS = 30;

// Kasavana-Smith classification: popularity (units vs 70% of an equal split) x unit margin (vs the sales-weighted average).
// Returns { ready: false, items, units } when there is too little costed data to judge, so the screen can say how far off it is.
function classifyMenu(ctx) {
  const recipes = recipeCosts(ctx);
  const items = [];
  for (const [variantId, m] of ctx.models) {
    const v = ctx.catalogById.get(variantId);
    if (!v || m.units <= 0 || v.selling_price <= 0) continue;
    const r = recipes.get(variantId);
    const cost = r && !r.missing ? r.cost : v.purchase_price;
    if (!(cost > 0)) continue; // no cost data: margin would be a lie
    items.push({ v, m, margin: v.selling_price - cost });
  }
  const totalUnits = items.reduce((s, i) => s + i.m.units, 0);
  if (items.length < MENU_MIN_ITEMS || totalUnits < MENU_MIN_UNITS) return { ready: false, items: items.length, units: totalUnits };
  const popular = (0.7 * totalUnits) / items.length;
  const avgMargin = items.reduce((s, i) => s + i.m.units * i.margin, 0) / totalUnits;
  const classified = items.map((i) => {
    const isPop = i.m.units >= popular;
    const highMargin = i.margin >= avgMargin;
    return { ...i, cls: isPop ? (highMargin ? 'star' : 'plowhorse') : (highMargin ? 'puzzle' : 'dog') };
  });
  return { ready: true, items: classified, popular, avgMargin, confidence: Math.min(1, totalUnits / 100) };
}

// The price a popular, thin-margin dish could move to: closes the gap to the average margin, capped at +8%.
const plowhorsePrice = (i, avgMargin) => roundUpHalf(i.v.selling_price + Math.min(avgMargin - i.margin, i.v.selling_price * 0.08));

function menuEngineering(ctx) {
  const menu = classifyMenu(ctx);
  if (!menu.ready) return [];
  const { popular, avgMargin, confidence } = menu;
  const out = [];
  for (const i of menu.items) {
    const monthly = (i.m.units * 30) / WINDOW_DAYS;
    const base = { sector: SECTOR, kind: 'menu_engineering', confidence, data: { variantId: i.v.variant_id, units: i.m.units, margin: fmt(i.margin), avgMargin: fmt(avgMargin) } };
    if (i.cls === 'plowhorse') {
      const target = plowhorsePrice(i, avgMargin);
      const gain = priceGain(monthly, i.margin, target - i.v.selling_price);
      if (gain <= 0) continue;
      out.push({ ...base, id: `menu:horse:${i.v.variant_id}`, severity: 'info', title: `${label(i.v)}: مطلوب جدًا بس هامشه ضعيف`,
        why: `من الأكتر مبيعًا (${i.m.units} وحدة) لكن هامشه ${fmt(i.margin)} تحت المتوسط ${fmt(avgMargin)}. رفع السعر لـ ${fmt(target)} (سقف +8%) بافتراض فقد ${VOLUME_LOSS * 100}% من الطلب بيزود الربح الشهري حوالي ${Math.round(gain)}.`,
        impactEGP: gain, action: { page: 'products', label: 'عدّل السعر' }, data: { ...base.data, class: 'plowhorse', suggestedPrice: fmt(target) } });
    } else if (i.cls === 'puzzle') {
      const gain = (popular - i.m.units) * i.margin * (30 / WINDOW_DAYS);
      out.push({ ...base, id: `menu:puzzle:${i.v.variant_id}`, severity: 'info', title: `${label(i.v)}: ربحه عالي بس مش بيتباع`,
        why: `هامشه ${fmt(i.margin)} أعلى من المتوسط لكن اتباع ${i.m.units} وحدة بس. حطّه في أول المنيو أو اقترحه على الكاشير؛ لو وصل لحد الأصناف المطلوبة (~${Math.round(popular)}) هيضيف حوالي ${Math.round(gain)} شهريًا.`,
        impactEGP: gain, action: { page: 'products', label: 'افتح الأصناف' }, data: { ...base.data, class: 'puzzle' } });
    } else if (i.cls === 'dog') {
      out.push({ ...base, id: `menu:dog:${i.v.variant_id}`, severity: 'info', title: `${label(i.v)}: ضعيف في الطلب والربح`,
        why: `اتباع ${i.m.units} وحدة بهامش ${fmt(i.margin)} (المتوسط ${fmt(avgMargin)}). فكّر في شطبه من المنيو أو إعادة تسعيره وتقليل تكلفته.`,
        impactEGP: i.margin * monthly, action: { page: 'products', label: 'افتح الأصناف' }, data: { ...base.data, class: 'dog' } });
    }
  }
  return out;
}

class RestaurantPack extends SectorPack {
  get sector() { return SECTOR; }

  detectors() { return [rush, prepTime, foodCost, menuEngineering]; }
}

module.exports = { RestaurantPack, classifyMenu, plowhorsePrice };
