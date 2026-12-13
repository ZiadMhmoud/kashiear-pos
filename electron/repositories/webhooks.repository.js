const { db } = require('../database/db');
const { encryptSecret, decryptSecret } = require('../security/vault');

function format(row) {
  if (!row) return null;
  return {
    ...row,
    secret: decryptSecret(row.secret),
    events: JSON.parse(row.events || '[]'),
    is_active: !!row.is_active,
  };
}

function listWebhooks() {
  return db.prepare('SELECT * FROM webhooks ORDER BY id DESC').all().map(format);
}

function getWebhook(id) {
  return format(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id));
}

function createWebhook({ name, url, secret, events, is_active }) {
  const info = db.prepare(`
    INSERT INTO webhooks (name, url, secret, events, is_active) VALUES (?, ?, ?, ?, ?)
  `).run(name, url, encryptSecret(secret), JSON.stringify(events), is_active ? 1 : 0);
  return getWebhook(info.lastInsertRowid);
}

function updateWebhook(id, { name, url, events, is_active }) {
  // Saving (also the admin's own re-enable) clears any auto-disable record, so the counter restarts.
  db.prepare(`
    UPDATE webhooks SET name = ?, url = ?, events = ?, is_active = ?,
      consecutive_failures = 0, disabled_reason = NULL WHERE id = ?
  `).run(name, url, JSON.stringify(events), is_active ? 1 : 0, id);
  return getWebhook(id);
}

function deleteWebhook(id) {
  return db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes > 0;
}

// Switched off after this many deliveries in a row fail; the admin re-enables it from the page.
const AUTO_DISABLE_AFTER = 20;
const AUTO_DISABLE_REASON = 'توقف تلقائيًا بعد فشل متكرر';

function recordDelivery(id, status, error) {
  const ok = status >= 200 && status < 300;
  if (ok) {
    db.prepare(`UPDATE webhooks SET last_status = ?, last_error = NULL, last_delivery_at = CURRENT_TIMESTAMP,
      consecutive_failures = 0, disabled_reason = NULL WHERE id = ?`).run(status, id);
    return true;
  }
  db.prepare(`UPDATE webhooks SET last_status = ?, last_error = ?, last_delivery_at = CURRENT_TIMESTAMP,
    consecutive_failures = consecutive_failures + 1,
    is_active = CASE WHEN consecutive_failures + 1 >= ? THEN 0 ELSE is_active END,
    disabled_reason = CASE WHEN consecutive_failures + 1 >= ? THEN ? ELSE disabled_reason END
    WHERE id = ?`).run(status, error, AUTO_DISABLE_AFTER, AUTO_DISABLE_AFTER, AUTO_DISABLE_REASON, id);
  return false;
}

const MAX_QUEUED = 500; // per webhook: a dead endpoint must not fill the database

function queueRetry(webhookId, event, body, attempts, waitMinutes) {
  const waiting = db.prepare('SELECT COUNT(*) AS n FROM webhook_outbox WHERE webhook_id = ?').get(webhookId).n;
  if (waiting >= MAX_QUEUED) return false;
  db.prepare(`INSERT INTO webhook_outbox (webhook_id, event, body, attempts, next_at) VALUES (?, ?, ?, ?, datetime('now', ?))`)
    .run(webhookId, event, body, attempts, `+${waitMinutes} minutes`);
  return true;
}
const dueRetries = () => db.prepare("SELECT * FROM webhook_outbox WHERE next_at <= datetime('now') ORDER BY id LIMIT 50").all();
const deleteRetry = (id) => db.prepare('DELETE FROM webhook_outbox WHERE id = ?').run(id);
const rescheduleRetry = (id, attempts, waitMinutes) =>
  db.prepare("UPDATE webhook_outbox SET attempts = ?, next_at = datetime('now', ?) WHERE id = ?").run(attempts, `+${waitMinutes} minutes`, id);

module.exports = { queueRetry, dueRetries, deleteRetry, rescheduleRetry, listWebhooks, getWebhook, createWebhook, updateWebhook, deleteWebhook, recordDelivery, AUTO_DISABLE_AFTER };
