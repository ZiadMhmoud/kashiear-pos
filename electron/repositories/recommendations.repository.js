// SQL for the smart-recommendations screen: what the owner did with each recommendation,
// the savings figures built from that, and the lookups a one-tap purchase order needs.
// Business rules (how long a dismissal lasts, how savings are estimated) live in
// services/recommendations.service.js.
const { db } = require('../database/db');

function record({ insightId, kind, action, snoozeUntil = null, impactEGP = 0, savedEGP = 0, savingType = null, refType = null, refId = null, userId = null }) {
  return db.prepare(`
    INSERT INTO insight_actions (insight_id, kind, action, snooze_until, impact_egp, saved_egp, saving_type, ref_type, ref_id, user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(insightId, kind, action, snoozeUntil, impactEGP, savedEGP, savingType, refType, refId, userId).lastInsertRowid;
}

// Recommendation ids that should stay out of the list right now. Times are UTC "YYYY-MM-DD HH:MM:SS".
function getHiddenInsightIds({ now, dismissedSince, actedSince }) {
  return db.prepare(`
    SELECT DISTINCT insight_id FROM insight_actions
    WHERE (action = 'snoozed' AND snooze_until > @now)
       OR (action = 'dismissed' AND created_at >= @dismissedSince)
       OR (action = 'acted' AND created_at >= @actedSince)
  `).all({ now, dismissedSince, actedSince }).map((r) => r.insight_id);
}

function hasActionSince(insightId, action, since) {
  return Boolean(db.prepare('SELECT 1 FROM insight_actions WHERE insight_id = ? AND action = ? AND created_at >= ? LIMIT 1').get(insightId, action, since));
}

// Saving estimates recorded on acted rows between two local dates (from inclusive, to exclusive).
function sumSaved(savingType, fromDate, toDate) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(saved_egp), 0) AS total FROM insight_actions
    WHERE action = 'acted' AND saving_type = ?
      AND date(created_at, 'localtime') >= ? AND date(created_at, 'localtime') < ?
  `).get(savingType, fromDate, toDate);
  return row.total;
}

// Cost and number of waste entries between two local dates (from inclusive, to exclusive).
function wasteBetween(fromDate, toDate) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(quantity * unit_cost), 0) AS total, COUNT(*) AS entries FROM waste_log
    WHERE date(created_at, 'localtime') >= ? AND date(created_at, 'localtime') < ?
  `).get(fromDate, toDate);
  return { total: row.total, entries: row.entries };
}

function getVariantForPurchase(variantId) {
  return db.prepare(`
    SELECT pv.id AS variant_id, p.name AS product_name, pv.size, pv.color, pv.purchase_price, pv.selling_price
    FROM product_variants pv
    JOIN products p ON p.id = pv.product_id
    WHERE pv.id = ?
  `).get(variantId);
}

function getPurchaseSupplier(purchaseId) {
  return db.prepare(`
    SELECT s.id AS supplier_id, s.name AS supplier_name, s.phone AS supplier_phone
    FROM purchases p JOIN suppliers s ON s.id = p.supplier_id
    WHERE p.id = ?
  `).get(purchaseId);
}

module.exports = {
  record,
  getHiddenInsightIds,
  hasActionSince,
  sumSaved,
  wasteBetween,
  getVariantForPurchase,
  getPurchaseSupplier,
};
