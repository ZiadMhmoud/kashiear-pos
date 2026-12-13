const { logError } = require('./logger.service');
const crypto = require('node:crypto');
const repo = require('../repositories/webhooks.repository');
const { assertPublicHttpsUrl, safeHttpsPost, BLOCKED_MESSAGE } = require('../security/safeUrl');

const WEBHOOK_EVENTS = ['sale.created', 'return.processed', 'customer.created'];
const DELIVERY_TIMEOUT_MS = 10000;
// Minutes to wait after the 1st, 2nd, 3rd, 4th failed delivery; the 5th failure gives up (last_error shows it).
const RETRY_WAIT_MINUTES = [1, 5, 30, 120];

function clean(data) {
  const name = String(data?.name || '').trim();
  const url = String(data?.url || '').trim();
  if (!name) throw new Error('اسم الويب هوك مطلوب');
  if (name.length > 100) throw new Error('اسم الويب هوك طويل جدًا (100 حرف كحد أقصى)');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('رابط الويب هوك غير صالح');
  }
  if (parsed.protocol !== 'https:') throw new Error('الرابط لازم يبدأ بـ https');
  const events = Array.isArray(data?.events) ? [...new Set(data.events.filter((e) => WEBHOOK_EVENTS.includes(e)))] : [];
  if (!events.length) throw new Error('اختر حدثًا واحدًا على الأقل');
  return { name, url, events, is_active: data?.is_active !== false };
}

// Same checks as clean() plus the internal-address guard, so a bad URL is refused when saved, not only when sent.
async function cleanChecked(data) {
  const hook = clean(data);
  try {
    await assertPublicHttpsUrl(hook.url);
  } catch (e) {
    throw new Error(e.code ? 'تعذر الوصول لعنوان الرابط' : e.message);
  }
  return hook;
}

function sign(secret, body) {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

// One signed POST of an already built body; the result is stored on the row so the page shows the last delivery.
// retry = worth sending again later (no connection, timeout, 5xx, 429); a 4xx is the receiver refusing it.
async function send(hook, event, body) {
  // Hooks saved before HTTPS (or this internal-address check) became mandatory are refused too; the user must edit them.
  try {
    await assertPublicHttpsUrl(hook.url);
  } catch (e) {
    // A DNS hiccup is worth retrying; a refused URL never is.
    const refused = !e.code;
    const error = refused ? e.message : 'تعذر الوصول لعنوان الرابط';
    repo.recordDelivery(hook.id, null, error);
    return { ok: false, status: null, error, retry: !refused };
  }
  try {
    // No redirects and a connect-time address check: a public host cannot bounce or rebind the request to an internal one.
    const response = await safeHttpsPost(hook.url, {
      headers: {
        'Content-Type': 'application/json',
        'X-Fox-Event': event,
        'X-Fox-Signature': sign(hook.secret, body),
      },
      body,
      timeoutMs: DELIVERY_TIMEOUT_MS,
    });
    repo.recordDelivery(hook.id, response.status, response.ok ? null : `HTTP ${response.status}`);
    return { ok: response.ok, status: response.status, retry: response.status >= 500 || response.status === 429 };
  } catch (error) {
    if (error?.code === 'EBLOCKED') { // the host resolved to an internal address at connect time (rebinding)
      repo.recordDelivery(hook.id, null, BLOCKED_MESSAGE);
      return { ok: false, status: null, error: BLOCKED_MESSAGE, retry: false };
    }
    // The raw error can name internal hosts/ports, so the row (shown on screen) gets a fixed message; the detail goes to the log.
    logError('[webhooks] فشل الإرسال:', error?.message);
    const message = error?.name === 'TimeoutError' ? 'انتهت مهلة الاتصال' : 'فشل الاتصال';
    repo.recordDelivery(hook.id, null, message);
    return { ok: false, status: null, error: message, retry: true };
  }
}

// `id` stays the same on every retry of this body, so the receiver can drop duplicates.
const buildBody = (event, payload) =>
  JSON.stringify({ id: crypto.randomUUID(), event, created_at: new Date().toISOString(), data: payload });

const deliver = (hook, event, payload) => send(hook, event, buildBody(event, payload));

// A dead endpoint or a dropped connection never blocks or fails the sale: the delivery waits in webhook_outbox.
async function deliverWithRetry(hook, event, payload) {
  const body = buildBody(event, payload);
  const result = await send(hook, event, body);
  if (!result.ok && result.retry) repo.queueRetry(hook.id, event, body, 1, RETRY_WAIT_MINUTES[0]);
  return result;
}

// Called every minute: sends the queued deliveries that are due, with the same body they first had.
let retrying = false; // a slow run must not overlap the next minute's run, or the same row is sent twice
async function retryPending() {
  if (retrying) return;
  retrying = true;
  try {
    await runRetries();
  } finally {
    retrying = false;
  }
}

async function runRetries() {
  for (const row of repo.dueRetries()) {
    const hook = repo.getWebhook(row.webhook_id);
    if (!hook || !hook.is_active) { repo.deleteRetry(row.id); continue; }
    const result = await send(hook, row.event, row.body);
    if (result.ok || !result.retry || row.attempts >= RETRY_WAIT_MINUTES.length) repo.deleteRetry(row.id);
    else repo.rescheduleRetry(row.id, row.attempts + 1, RETRY_WAIT_MINUTES[row.attempts]);
  }
}

// Fire-and-forget.
function dispatch(event, payload) {
  let hooks;
  try {
    hooks = repo.listWebhooks().filter((h) => h.is_active && h.events.includes(event));
  } catch (error) {
    logError('[webhooks] تعذر قراءة الويب هوكس:', error.message);
    return;
  }
  for (const hook of hooks) {
    deliverWithRetry(hook, event, payload).catch(() => {});
  }
}

module.exports = {
  WEBHOOK_EVENTS,
  sign,
  dispatch,
  retryPending,
  list: () => repo.listWebhooks(),
  create: async (data) => repo.createWebhook({ ...(await cleanChecked(data)), secret: `whsec_${crypto.randomBytes(24).toString('hex')}` }),
  update: async (id, data) => {
    if (!repo.getWebhook(id)) throw new Error('الويب هوك غير موجود');
    return repo.updateWebhook(id, await cleanChecked(data));
  },
  remove: (id) => repo.deleteWebhook(id),
  test: async (id) => {
    const hook = repo.getWebhook(id);
    if (!hook) throw new Error('الويب هوك غير موجود');
    return deliver(hook, 'ping', { message: 'Fox POS webhook test' });
  },
};
