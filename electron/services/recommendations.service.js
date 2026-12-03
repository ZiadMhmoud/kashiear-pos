// Smart recommendations: what the owner can do with a card (dismiss, snooze, order now),
// and the "what the system saved you" figure for the month.
//
// Savings are estimates and are kept deliberately modest:
//  - stockout: only when the owner actually placed an order from a stockout card. Counted once
//    per card, as impact x confidence (the margin we expected to lose, weighted by how sure we were).
//  - waste: only the part by which this month's daily waste cost is below the shop's own average of
//    the previous three months. Never counted if there is no earlier waste to compare with.
const aiRepo = require('../repositories/ai.repository');
const repo = require('../repositories/recommendations.repository');
const { transactionOf } = require('../database/transaction');
const { db } = require('../database/db');
const { requireAuth } = require('./auth.service');
const { createPurchaseDraftFromSuggestions } = require('./ai/purchaseDraft');

const DAY_MS = 86400000;
const DISMISS_DAYS = 30; // a dismissed card stays away for a month, then may come back if still true
const ACTED_DAYS = 3; // after ordering, the card rests about as long as a delivery takes
const DEFAULT_SNOOZE_DAYS = 7;
const MAX_SNOOZE_DAYS = 30;
const MAX_ITEMS = 200;
const MAX_QUANTITY = 100000;
const BASELINE_MONTHS = 3;

const pad = (n) => String(n).padStart(2, '0');
const toSql = (date) => date.toISOString().slice(0, 19).replace('T', ' '); // UTC, like CURRENT_TIMESTAMP
const dateKey = (y, m0, d) => `${y}-${pad(m0 + 1)}-${pad(d)}`;
const daysInMonth = (y, m0) => new Date(y, m0 + 1, 0).getDate();

function cleanId(value, name, max) {
  const text = String(value ?? '').trim();
  if (!text || text.length > max) throw new Error(`${name} غير صالح`);
  return text;
}

function hiddenInsightIds({ now = new Date() } = {}) {
  return repo.getHiddenInsightIds({
    now: toSql(now),
    dismissedSince: toSql(new Date(now.getTime() - DISMISS_DAYS * DAY_MS)),
    actedSince: toSql(new Date(now.getTime() - ACTED_DAYS * DAY_MS)),
  });
}

function dismissInsight({ insightId, kind } = {}) {
  const session = requireAuth();
  repo.record({ insightId: cleanId(insightId, 'رقم التوصية', 120), kind: String(kind ?? '').slice(0, 40), action: 'dismissed', userId: session.id });
  return { ok: true };
}

function snoozeInsight({ insightId, kind, days } = {}, { now = new Date() } = {}) {
  const session = requireAuth();
  const n = days == null ? DEFAULT_SNOOZE_DAYS : Number(days);
  if (!Number.isInteger(n) || n < 1 || n > MAX_SNOOZE_DAYS) throw new Error('مدة التأجيل غير صالحة');
  const until = new Date(now.getTime() + n * DAY_MS);
  repo.record({
    insightId: cleanId(insightId, 'رقم التوصية', 120), kind: String(kind ?? '').slice(0, 40),
    action: 'snoozed', snoozeUntil: toSql(until), userId: session.id,
  });
  return { ok: true, until: until.toISOString() };
}

function supplierMessage(invoiceNumber, lines) {
  const rows = lines.map((l) => `- ${l.name} × ${l.quantity}`).join('\n');
  return `طلب شراء ${invoiceNumber}\n${rows}\nبرجاء تأكيد الاستلام وميعاد التوصيل. شكرًا.`;
}

// One purchase draft per supplier. Names, prices and suppliers are read here, never taken from the screen.
// With insightId, the order also counts as acting on that card (once per card per rest period).
function createPurchaseDrafts({ items, insightId, impactEGP, confidence } = {}, { now = new Date() } = {}) {
  const session = requireAuth();
  if (!Array.isArray(items) || items.length === 0) throw new Error('اختر صنفًا واحدًا على الأقل');
  if (items.length > MAX_ITEMS) throw new Error('عدد الأصناف أكبر من المسموح');

  const byVariant = new Map();
  for (const raw of items) {
    const variantId = Number(raw?.variantId);
    const quantity = Number(raw?.quantity);
    if (!Number.isSafeInteger(variantId) || variantId <= 0) throw new Error('الصنف غير صالح');
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_QUANTITY) throw new Error('الكمية غير صالحة');
    byVariant.set(variantId, (byVariant.get(variantId) || 0) + quantity);
  }

  const groups = new Map(); // supplierId (or 0 = no supplier yet) -> lines
  const names = new Map();
  for (const [variantId, quantity] of byVariant) {
    const v = repo.getVariantForPurchase(variantId);
    if (!v) throw new Error('الصنف غير موجود');
    const last = aiRepo.getLastSupplierForVariant(variantId);
    const key = last?.supplier_id || 0;
    const name = [v.product_name, v.size, v.color].filter(Boolean).join(' - ');
    names.set(variantId, name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({
      variantId, productName: v.product_name, size: v.size, color: v.color, suggestedQuantity: quantity,
      unitPurchasePrice: Number(v.purchase_price) || 0, sellingPrice: Number(v.selling_price) || 0,
    });
  }

  return transactionOf(db).wrap(() => {
    const drafts = [];
    for (const [supplierKey, lines] of groups) {
      const made = createPurchaseDraftFromSuggestions(lines, supplierKey || null);
      const supplier = repo.getPurchaseSupplier(made.purchaseId);
      drafts.push({
        purchaseId: made.purchaseId,
        invoiceNumber: made.invoiceNumber,
        totalAmount: made.totalAmount,
        itemsCount: made.itemsCount,
        supplierId: supplier?.supplier_id ?? null,
        supplierName: supplier?.supplier_name ?? '',
        supplierPhone: supplier?.supplier_phone ?? '',
        whatsappText: supplierMessage(made.invoiceNumber, lines.map((l) => ({ name: names.get(l.variantId), quantity: l.suggestedQuantity }))),
      });
    }

    let savedEGP = 0;
    if (insightId) {
      const id = cleanId(insightId, 'رقم التوصية', 120);
      const impact = Math.min(10000000, Math.max(0, Number(impactEGP) || 0));
      const conf = Math.min(1, Math.max(0, Number(confidence) || 0));
      const alreadyCounted = repo.hasActionSince(id, 'acted', toSql(new Date(now.getTime() - ACTED_DAYS * DAY_MS)));
      savedEGP = alreadyCounted ? 0 : Math.round(impact * conf);
      repo.record({
        insightId: id, kind: 'stockout', action: 'acted', impactEGP: impact, savedEGP,
        savingType: savedEGP > 0 ? 'stockout' : null, refType: 'purchase', refId: drafts[0].purchaseId, userId: session.id,
      });
    }
    return { drafts, totalAmount: drafts.reduce((s, d) => s + d.totalAmount, 0), savedEGP };
  })();
}

// Saving figure for one calendar month (month0 = 0 for January).
function savingsForMonth(year, month0, now) {
  const from = dateKey(year, month0, 1);
  const next = new Date(year, month0 + 1, 1);
  const to = dateKey(next.getFullYear(), next.getMonth(), 1);
  const isCurrent = now.getFullYear() === year && now.getMonth() === month0;
  const elapsed = isCurrent ? now.getDate() : daysInMonth(year, month0);

  const stockout = repo.sumSaved('stockout', from, to);

  let wasteSaved = 0;
  let baselineDays = 0;
  let baselineCost = 0;
  for (let i = 1; i <= BASELINE_MONTHS; i += 1) {
    const d = new Date(year, month0 - i, 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    baselineCost += repo.wasteBetween(dateKey(d.getFullYear(), d.getMonth(), 1), dateKey(end.getFullYear(), end.getMonth(), 1)).total;
    baselineDays += daysInMonth(d.getFullYear(), d.getMonth());
  }
  // No entries this month usually means waste is not being logged, not that none happened: count nothing then.
  const current = repo.wasteBetween(from, to); // no row exists for days that have not happened yet
  if (baselineCost > 0 && current.entries > 0) {
    wasteSaved = Math.max(0, (baselineCost / baselineDays) - (current.total / elapsed)) * elapsed;
  }

  const parts = [
    { key: 'waste', value: Math.round(wasteSaved) },
    { key: 'stockout', value: Math.round(stockout) },
  ].filter((p) => p.value > 0);
  return { parts, total: parts.reduce((s, p) => s + p.value, 0) };
}

function getMonthlySavings({ now = new Date() } = {}) {
  requireAuth();
  const y = now.getFullYear();
  const m = now.getMonth();
  const current = savingsForMonth(y, m, now);
  const prev = new Date(y, m - 1, 1);
  const previous = savingsForMonth(prev.getFullYear(), prev.getMonth(), now);
  return {
    month: `${y}-${pad(m + 1)}`,
    total: current.total,
    parts: current.parts,
    previousTotal: previous.total,
    changePct: previous.total > 0 ? Math.round(((current.total - previous.total) / previous.total) * 100) : null,
    estimate: true,
  };
}

module.exports = { hiddenInsightIds, dismissInsight, snoozeInsight, createPurchaseDrafts, getMonthlySavings };
