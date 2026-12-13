// Central-server outgoing webhooks (PostgreSQL + SSRF protection + HMAC-SHA256).
// Designed to be dispatched through BullMQ (centralQueues.service.js) with
// automatic retries and exponential backoff, without blocking API responses.
const crypto = require('node:crypto');
const { assertPublicHttpsUrl, safeHttpsPost, BLOCKED_MESSAGE } = require('../security/safeUrl');

const CENTRAL_WEBHOOK_EVENTS = ['sale.created', 'return.processed', 'customer.created', 'sync.pushed'];
const DELIVERY_TIMEOUT_MS = 10_000;
const AUTO_DISABLE_AFTER = 20;
const AUTO_DISABLE_REASON = 'توقف تلقائيًا بعد فشل متكرر';

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS central_webhooks (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_status INTEGER,
    last_error TEXT,
    last_delivery_at TIMESTAMPTZ,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    disabled_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_central_webhooks_active
    ON central_webhooks (is_active);
`;

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function formatPublic(row) {
  if (!row) return null;
  const events = Array.isArray(row.events) ? row.events : JSON.parse(row.events || '[]');
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    events,
    is_active: Boolean(row.is_active),
    last_status: row.last_status ?? null,
    last_error: row.last_error ?? null,
    last_delivery_at: row.last_delivery_at ?? null,
    consecutive_failures: Number(row.consecutive_failures || 0),
    disabled_reason: row.disabled_reason ?? null,
    created_at: row.created_at ?? null,
  };
}

function clean(data) {
  const name = String(data?.name || '').trim();
  const url = String(data?.url || '').trim();
  if (!name) throw badRequest('اسم الويب هوك مطلوب');
  if (name.length > 100) throw badRequest('اسم الويب هوك طويل جداً (100 حرف كحد أقصى)');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw badRequest('رابط الويب هوك غير صالح');
  }
  if (parsed.protocol !== 'https:') throw badRequest('الرابط لازم يبدأ بـ https');
  const events = Array.isArray(data?.events)
    ? [...new Set(data.events.filter((e) => CENTRAL_WEBHOOK_EVENTS.includes(e)))]
    : [];
  if (!events.length) throw badRequest('اختر حدثًا واحدًا على الأقل');
  return { name, url, events, is_active: data?.is_active !== false };
}

async function cleanChecked(data) {
  const hook = clean(data);
  try {
    await assertPublicHttpsUrl(hook.url);
  } catch (error) {
    throw badRequest(error.code ? 'تعذر الوصول لعنوان الرابط' : error.message);
  }
  return hook;
}

// Signing secrets are sealed with AES-256-GCM under WEBHOOK_SECRET_KEY (any long random string; keep it out of the database).
// shortcut: without the key the secret is stored as before (plain) with a warning; set the key and rows are sealed on their next delivery.
function sealKey() {
  const raw = process.env.WEBHOOK_SECRET_KEY;
  return raw && raw.trim().length >= 16 ? crypto.createHash('sha256').update(raw.trim()).digest() : null;
}

function sealSecret(plain) {
  const key = sealKey();
  if (!key) {
    console.warn('⚠️ [webhooks]: WEBHOOK_SECRET_KEY is not set (16+ chars); webhook secrets are stored unencrypted.');
    return plain;
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `enc:gcm:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data.toString('hex')}`;
}

function openSecret(stored) {
  if (!String(stored).startsWith('enc:gcm:')) return stored; // legacy plain row
  const key = sealKey();
  if (!key) throw new Error('WEBHOOK_SECRET_KEY مطلوب لفك تشفير سر الويب هوك');
  const [iv, tag, data] = stored.slice(8).split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString('utf8');
}

function sign(secret, body) {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

async function list(queryRead) {
  const res = await queryRead('SELECT * FROM central_webhooks ORDER BY id DESC');
  return res.rows.map(formatPublic);
}

async function create(queryWrite, data) {
  const cleaned = await cleanChecked(data);
  const secret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
  const res = await queryWrite(
    `INSERT INTO central_webhooks (name, url, secret, events, is_active)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     RETURNING *`,
    [cleaned.name, cleaned.url, sealSecret(secret), JSON.stringify(cleaned.events), cleaned.is_active]
  );
  // Return secret once upon creation, matching sync-devices pattern.
  return { ...formatPublic(res.rows[0]), secret };
}

async function update(queryWrite, queryRead, id, data) {
  const existing = await queryRead('SELECT id FROM central_webhooks WHERE id = $1 LIMIT 1', [id]);
  if (!existing.rows.length) {
    const err = new Error('الويب هوك غير موجود');
    err.statusCode = 404;
    throw err;
  }
  const cleaned = await cleanChecked(data);
  const res = await queryWrite(
    `UPDATE central_webhooks
     SET name = $1, url = $2, events = $3::jsonb, is_active = $4,
         consecutive_failures = 0, disabled_reason = NULL
     WHERE id = $5
     RETURNING *`,
    [cleaned.name, cleaned.url, JSON.stringify(cleaned.events), cleaned.is_active, id]
  );
  return formatPublic(res.rows[0]);
}

async function remove(queryWrite, id) {
  const res = await queryWrite('DELETE FROM central_webhooks WHERE id = $1 RETURNING id', [id]);
  return res.rows.length > 0;
}

async function recordDelivery(queryWrite, id, status, error) {
  const ok = status >= 200 && status < 300;
  if (ok) {
    await queryWrite(
      `UPDATE central_webhooks
       SET last_status = $1, last_error = NULL, last_delivery_at = CURRENT_TIMESTAMP,
           consecutive_failures = 0, disabled_reason = NULL
       WHERE id = $2`,
      [status, id]
    );
    return true;
  }
  await queryWrite(
    `UPDATE central_webhooks
     SET last_status = $1,
         last_error = $2,
         last_delivery_at = CURRENT_TIMESTAMP,
         consecutive_failures = consecutive_failures + 1,
         is_active = CASE WHEN consecutive_failures + 1 >= $3 THEN FALSE ELSE is_active END,
         disabled_reason = CASE WHEN consecutive_failures + 1 >= $3 THEN $4 ELSE disabled_reason END
     WHERE id = $5`,
    [status, error, AUTO_DISABLE_AFTER, AUTO_DISABLE_REASON, id]
  );
  return false;
}

/**
 * Perform one SSRF-guarded, HMAC-signed HTTPS POST delivery for a webhook row.
 * Returns { ok, status, retry, error?, skipped? }.
 */
async function deliverSignedWebhook({ queryRead, queryWrite, hookId, event, body, allowInactive = false }) {
  const res = await queryRead('SELECT * FROM central_webhooks WHERE id = $1 LIMIT 1', [hookId]);
  const hook = res.rows[0];
  if (!hook || (!allowInactive && !hook.is_active)) {
    return { ok: false, skipped: true, retry: false };
  }

  let secret;
  try {
    secret = openSecret(hook.secret);
  } catch (error) {
    await recordDelivery(queryWrite, hook.id, null, 'تعذر فك تشفير سر الويب هوك');
    return { ok: false, status: null, error: 'تعذر فك تشفير سر الويب هوك', retry: false };
  }
  if (!hook.secret.startsWith('enc:gcm:') && sealKey()) {
    await queryWrite('UPDATE central_webhooks SET secret = $1 WHERE id = $2', [sealSecret(secret), hook.id]);
  }

  try {
    await assertPublicHttpsUrl(hook.url);
  } catch (error) {
    const refused = !error.code;
    const message = refused ? error.message : 'تعذر الوصول لعنوان الرابط';
    await recordDelivery(queryWrite, hook.id, null, message);
    return { ok: false, status: null, error: message, retry: !refused };
  }

  try {
    const response = await safeHttpsPost(hook.url, {
      headers: {
        'Content-Type': 'application/json',
        'X-Fox-Event': event,
        'X-Fox-Signature': sign(secret, body),
      },
      body,
      timeoutMs: DELIVERY_TIMEOUT_MS,
    });
    await recordDelivery(queryWrite, hook.id, response.status, response.ok ? null : `HTTP ${response.status}`);
    return {
      ok: response.ok,
      status: response.status,
      retry: response.status >= 500 || response.status === 429,
      error: response.ok ? undefined : `HTTP ${response.status}`,
    };
  } catch (error) {
    if (error?.code === 'EBLOCKED') {
      await recordDelivery(queryWrite, hook.id, null, BLOCKED_MESSAGE);
      return { ok: false, status: null, error: BLOCKED_MESSAGE, retry: false };
    }
    const message = error?.name === 'TimeoutError' ? 'انتهت مهلة الاتصال' : 'فشل الاتصال';
    await recordDelivery(queryWrite, hook.id, null, message);
    return { ok: false, status: null, error: message, retry: true };
  }
}

/**
 * Enqueue (or directly deliver when queue helper is absent) a signed event
 * to every active central webhook subscribed to `event`.
 */
async function dispatchEvent({ queryRead, queryWrite, enqueueWebhook, event, payload }) {
  if (!CENTRAL_WEBHOOK_EVENTS.includes(event)) return { matched: 0, queued: 0 };
  const res = await queryRead(
    `SELECT id FROM central_webhooks WHERE is_active = TRUE AND events ? $1`,
    [event]
  );
  if (!res.rows.length) return { matched: 0, queued: 0 };

  const body = JSON.stringify({ id: crypto.randomUUID(), event, created_at: new Date().toISOString(), data: payload });
  let queued = 0;
  for (const row of res.rows) {
    if (enqueueWebhook) {
      await enqueueWebhook({ hookId: row.id, event, body });
      queued += 1;
    } else {
      deliverSignedWebhook({ queryRead, queryWrite, hookId: row.id, event, body }).catch(() => {});
    }
  }
  return { matched: res.rows.length, queued };
}

async function testWebhook({ queryRead, queryWrite, id }) {
  const res = await queryRead('SELECT id FROM central_webhooks WHERE id = $1 LIMIT 1', [id]);
  if (!res.rows.length) {
    const err = new Error('الويب هوك غير موجود');
    err.statusCode = 404;
    throw err;
  }
  const body = JSON.stringify({
    id: crypto.randomUUID(),
    event: 'ping',
    created_at: new Date().toISOString(),
    data: { message: 'Fox Cloud Central webhook test' },
  });
  return deliverSignedWebhook({
    queryRead,
    queryWrite,
    hookId: id,
    event: 'ping',
    body,
    allowInactive: true,
  });
}

module.exports = {
  CENTRAL_WEBHOOK_EVENTS,
  AUTO_DISABLE_AFTER,
  SCHEMA_SQL,
  sign,
  list,
  create,
  update,
  remove,
  deliverSignedWebhook,
  dispatchEvent,
  testWebhook,
};
