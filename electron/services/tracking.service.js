/**
 * متابعة العميل لسيارته: لقطة آمنة من أمر الشغل بتتبعت للـ Worker، ومنها الصفحة العامة اللي العميل بيفتحها من الـ QR.
 * البرنامج يفضل شغال من غير نت: اللقطة بتتبعت كل ما تتغير، ولو الإنترنت واقف بتتعاد في الدورة اللي بعدها.
 * اللقطة مفيهاش رقم تليفون العميل ولا اسمه الكامل ولا أي تكلفة أو ربح.
 */
const crypto = require('node:crypto');
const { db } = require('../database/db');
const repo = require('../repositories/autoWorkshop.repository');
const workshop = require('./autoWorkshop.service');
const Settings = require('../repositories/settings.repository');
const INTAKE = require('../../shared/vehicleIntake.json');
const { renderTrackingHtml } = require('../../shared/trackingPage');
const { sanitizeTrackingSnapshot } = require('../../shared/trackingSnapshotSchema');
const { encryptSecret, decryptSecret } = require('../security/vault');
const localTrackingServer = require('./localTrackingServer.service');

const DATA_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_PHOTO_CHARS = 220_000; // the screen shrinks photos first (about 160 KB); this is the hard stop
const MAX_PHOTOS = 6; // keeps one snapshot well under the Worker's 1.5 MB body limit
const PUBLISH_EVERY_MS = 15_000;
const DEFAULT_OPEN_LINK_DAYS = 30;
const DEFAULT_POST_DELIVERY_DAYS = 3;
const sha256Hex = (value) => crypto.createHash('sha256').update(String(value || '')).digest('hex');
const DAY_MS = 86_400_000;

const STATUS_TEXT = {
  received: ['تم استلام سيارتك', 'سُجّلت الشكوى وقراءة العدّاد.'],
  diagnosing: ['بدأ الفحص', 'فحص شامل لتحديد المطلوب بدقة.'],
  awaiting_approval: ['أُرسل عرض السعر', 'تفاصيل الأعمال والتكلفة بانتظار موافقتك.'],
  in_progress: ['تمت الموافقة وبدأ العمل', 'بدأ الفني تنفيذ الأعمال.'],
  ready: ['سيارتك جاهزة', 'تقدر تمرّ على الورشة وتستلمها.'],
  delivered: ['تم تسليم السيارة', 'شكرًا لثقتك بنا.'],
  cancelled: ['تم إلغاء أمر الشغل', ''],
};

const iso = (sqlite) => (sqlite ? `${String(sqlite).replace(' ', 'T')}Z` : null);
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const setting = (key) => {
  try { return String(Settings.get(key) || '').trim(); } catch { return ''; }
};

function secret(key, make) {
  let v = setting(key);
  if (!v) { v = make(); Settings.set(key, v); }
  return v;
}

// ---- what the customer sees ----
function dueText(reminder) {
  if (!reminder) return null;
  const when = [reminder.due_odometer ? `${Number(reminder.due_odometer).toLocaleString('en-US')} كم` : '', reminder.due_date || ''].filter(Boolean).join(' أو ');
  return `ستذكّرك الورشة بالصيانة القادمة (${reminder.kind}) عند ${when}.`;
}

function buildFaults(order, intake) {
  const faults = [];
  if (order.diagnosis) {
    for (const rawLine of String(order.diagnosis).split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line) faults.push({ title: line, source: 'diagnosis' });
    }
  }
  if (intake?.damages?.length) {
    for (const d of intake.damages) {
      const typeLabel = INTAKE.damageTypes[d.type] || d.type || 'ملاحظة';
      const title = [typeLabel, d.zone].filter(Boolean).join(' · ');
      faults.push({ title, note: d.note || null, source: 'intake' });
    }
  }
  return faults;
}

function buildSnapshot(orderId) {
  const order = workshop.getOrder(orderId);
  const rawOrder = repo.getOrder(order.id);
  const vehicle = repo.getVehicle(order.vehicle_id);
  const events = repo.listEvents(order.id);
  const intakeRow = repo.getIntake(order.id);
  let intake = null;
  if (intakeRow) {
    try {
      intake = { ...intakeRow, damages: JSON.parse(intakeRow.damages || '[]') };
    } catch { intake = null; }
  }
  const done = ['ready', 'delivered'].includes(order.status);
  const readyEvent = [...events].reverse().find((e) => e.status === 'ready');

  const timeline = events.map((e) => {
    if (e.kind === 'status') {
      const [title, note] = STATUS_TEXT[e.status] || [e.status, ''];
      return { at: iso(e.created_at), title, note: e.status === 'received' && order.complaint ? `${note} الشكوى: ${text(order.complaint, 120)}` : note };
    }
    const [title, ...rest] = String(e.note || '').split('\n');
    return { at: iso(e.created_at), title, note: rest.join(' ') };
  });

  let invoice = null;
  if (order.status === 'delivered' && order.sale_id) {
    const sale = db.prepare('SELECT id, total_amount, created_at FROM sales WHERE id = ?').get(order.sale_id);
    if (sale) invoice = { number: `INV-${String(sale.id).padStart(6, '0')}`, at: iso(sale.created_at), total: sale.total_amount };
  }

  const snapshotCore = sanitizeTrackingSnapshot({
    v: 1,
    expires_at: rawOrder?.tracking_expires_at || computeExpiresAt(order),
    shop: {
      name: setting('store_name') || 'الورشة',
      tagline: setting('store_tagline') || 'لصيانة السيارات',
      phone: setting('store_phone'),
      address: setting('store_address'),
      hours: setting('store_hours'),
    },
    order: {
      number: order.order_number.replace(/^WO-0*/, ''),
      status: order.status,
      opened_at: iso(order.opened_at),
      closed_at: iso(order.closed_at),
      ready_at: readyEvent ? iso(readyEvent.created_at) : null,
      expected_delivery_at: order.expected_delivery_at || null,
      diagnosis: order.diagnosis || null,
      mechanic: order.mechanic || null,
    },
    vehicle: {
      plate: vehicle.plate, city: vehicle.plate_city, kind: vehicle.plate_kind,
      make: vehicle.make, model: vehicle.model, year: vehicle.year, color: vehicle.color,
    },
    faults: buildFaults(order, intake),
    lines: order.lines.map((l) => ({ description: l.description, quantity: l.quantity, total: l.line_total, done: done || !!l.done })),
    total: order.total,
    due: order.status === 'ready' ? order.total : 0,
    timeline,
    photos: repo.listPhotos(order.id).map((p) => ({ id: p.id, phase: p.phase, caption: p.caption, src: p.data })),
    invoice,
    next_service: order.status === 'delivered' ? dueText(repo.getVehicleDueReminder(order.vehicle_id)) : null,
  }, { includeDecision: false });

  // Deterministic version key so local/LAN polling updates immediately on any change without breaking publishOne deduplication.
  const updated_at = crypto.createHash('sha256').update(JSON.stringify(snapshotCore)).digest('hex').slice(0, 16);
  return sanitizeTrackingSnapshot({ ...snapshotCore, updated_at }, { includeDecision: false });
}

// The in-app preview: the same page the customer gets, frozen at this moment.
function getPreviewHtml(orderId) {
  return renderTrackingHtml(buildSnapshot(orderId));
}

const credentials = () => ({
  device: require('../security/deviceId').getDeviceId(),
  key: secret('tracking_write_key', () => crypto.randomBytes(32).toString('hex')),
});

// ---- the public link ----
function normalizeHttpsOrigin(value, label = 'رابط المتابعة') {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} غير صالح`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`${label} يجب أن يبدأ بـ https:// بدون بيانات دخول أو معلمات`);
  }
  return parsed.origin;
}

function baseUrl() {
  const explicit = String(process.env.FOX_TRACKING_CLOUD_URL || '').trim() || setting('tracking_cloud_url');
  if (explicit) {
    try { return normalizeHttpsOrigin(explicit); } catch { return null; }
  }
  const { getTimeEndpoint } = require('./licenseClock.service');
  const endpoint = getTimeEndpoint();
  return endpoint ? new URL(endpoint).origin : null;
}

function tunnelBaseUrl() {
  const raw = String(process.env.FOX_TRACKING_PUBLIC_URL || '').trim() || setting('tracking_public_url');
  if (!raw) return null;
  try { return normalizeHttpsOrigin(raw); } catch { return null; }
}

function getPostDeliveryDays() {
  const n = Math.trunc(Number(setting('tracking_post_delivery_days')));
  if (!Number.isFinite(n) || n < 1 || n > 30) return DEFAULT_POST_DELIVERY_DAYS;
  return n;
}

function computeExpiresAt(order, overrideDays = null) {
  if (overrideDays !== null && overrideDays !== undefined) {
    const days = Math.min(90, Math.max(1, Math.trunc(Number(overrideDays))));
    return new Date(Date.now() + (days * DAY_MS)).toISOString();
  }
  if (order && ['delivered', 'cancelled'].includes(order.status)) {
    const postDays = getPostDeliveryDays();
    const closedMs = order.closed_at ? Date.parse(iso(order.closed_at)) : NaN;
    const candidateMs = Number.isFinite(closedMs) ? closedMs + (postDays * DAY_MS) : 0;
    const targetMs = candidateMs > Date.now() ? candidateMs : Date.now() + (postDays * DAY_MS);
    return new Date(targetMs).toISOString();
  }
  return new Date(Date.now() + (DEFAULT_OPEN_LINK_DAYS * DAY_MS)).toISOString();
}

function getTrackingEndpoints() {
  return {
    publicUrl: tunnelBaseUrl() || '',
    cloudUrl: baseUrl() || '',
    postDeliveryDays: getPostDeliveryDays(),
  };
}

function setTrackingEndpoints({ publicUrl, cloudUrl, postDeliveryDays } = {}) {
  if (publicUrl !== undefined) {
    const cleanPublic = normalizeHttpsOrigin(publicUrl, 'رابط Tunnel العام');
    Settings.set('tracking_public_url', cleanPublic || '');
  }
  if (cloudUrl !== undefined) {
    const cleanCloud = normalizeHttpsOrigin(cloudUrl, 'رابط الخادم السحابي');
    Settings.set('tracking_cloud_url', cleanCloud || '');
  }
  if (postDeliveryDays !== undefined && postDeliveryDays !== null && postDeliveryDays !== '') {
    const days = Math.trunc(Number(postDeliveryDays));
    if (!Number.isFinite(days) || days < 1 || days > 30) {
      throw new Error('مدة صلاحية الرابط بعد التسليم لازم تكون بين 1 و 30 يوم');
    }
    Settings.set('tracking_post_delivery_days', String(days));
  }
  return getTrackingEndpoints();
}

function resolveStoredToken(order) {
  if (!order) return null;
  if (order.tracking_token_enc) {
    const dec = decryptSecret(order.tracking_token_enc);
    if (dec) return dec;
  }
  return order.tracking_token || null;
}

function ensureToken(orderId) {
  const order = repo.getOrder(Number(orderId));
  if (!order) throw new Error('أمر الشغل غير موجود');

  const expired = repo.isTrackingRowExpired(order);
  if (!expired) {
    if (order.tracking_token_enc) {
      const existing = decryptSecret(order.tracking_token_enc);
      if (existing) {
        const expiresAt = order.tracking_expires_at || computeExpiresAt(order);
        if (!order.tracking_expires_at || !order.tracking_token_hash) {
          repo.replaceTrackingToken(order.id, sha256Hex(existing), order.tracking_token_enc, expiresAt);
        }
        return { token: existing, tokenHash: order.tracking_token_hash || sha256Hex(existing), expiresAt };
      }
    }
    if (order.tracking_token) {
      const tokenHash = sha256Hex(order.tracking_token);
      const tokenEnc = encryptSecret(order.tracking_token);
      const expiresAt = order.tracking_expires_at || computeExpiresAt(order);
      repo.replaceTrackingToken(order.id, tokenHash, tokenEnc, expiresAt);
      return { token: order.tracking_token, tokenHash, expiresAt };
    }
  }

  // 256-bit cryptographically random unguessable token; SQLite stores only its SHA-256 hash + vault-encrypted copy.
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(token);
  const tokenEnc = encryptSecret(token);
  const expiresAt = computeExpiresAt(order);
  repo.replaceTrackingToken(order.id, tokenHash, tokenEnc, expiresAt);
  return { token, tokenHash, expiresAt };
}

function getLink(orderId) {
  const { token, expiresAt } = ensureToken(orderId);
  const base = baseUrl();
  const tBase = tunnelBaseUrl();
  const cloudUrl = base ? `${base}/t/${token}` : null;
  const tunnelUrl = tBase ? `${tBase}/t/${token}` : null;
  const { localhostUrl, lanUrl } = localTrackingServer.getLocalUrls(token);
  const hasRealLan = Boolean(lanUrl && lanUrl !== localhostUrl);
  const url = cloudUrl || tunnelUrl || (hasRealLan ? lanUrl : null) || localhostUrl;
  const mode = cloudUrl ? 'cloud' : tunnelUrl ? 'tunnel' : 'lan';
  if (!url) throw new Error('رابط المتابعة محتاج خادم الترخيص (FOX_LICENSE_TIME_URL) متظبط');
  return { token, url, mode, expiresAt, postDeliveryDays: getPostDeliveryDays(), cloudUrl, tunnelUrl, lanUrl, localhostUrl };
}

async function getLinkWithQr(orderId) {
  const { token, expiresAt } = ensureToken(orderId);
  const existingLocal = localTrackingServer.getLocalUrls(token);
  if (!existingLocal.port) {
    await localTrackingServer.ensureStarted();
  }
  const base = baseUrl();
  const tBase = tunnelBaseUrl();
  const cloudUrl = base ? `${base}/t/${token}` : null;
  const tunnelUrl = tBase ? `${tBase}/t/${token}` : null;
  const { localhostUrl, lanUrl } = localTrackingServer.getLocalUrls(token);
  const hasRealLan = Boolean(lanUrl && lanUrl !== localhostUrl);
  const url = cloudUrl || tunnelUrl || (hasRealLan ? lanUrl : null) || localhostUrl;
  const mode = cloudUrl ? 'cloud' : tunnelUrl ? 'tunnel' : 'lan';
  const qrDataUrl = await require('qrcode').toDataURL(url, { width: 320, margin: 2 });
  return { token, url, mode, expiresAt, postDeliveryDays: getPostDeliveryDays(), cloudUrl, tunnelUrl, lanUrl, localhostUrl, qrDataUrl };
}

function setTrackingExpiry(orderId, days) {
  const d = Math.trunc(Number(days));
  if (!Number.isFinite(d) || d < 1 || d > 90) {
    throw new Error('مدة الصلاحية لازم تكون بين 1 و 90 يوم');
  }
  const { tokenHash } = ensureToken(orderId);
  const expiresAt = computeExpiresAt(null, d);
  repo.setTrackingExpiry(Number(orderId), expiresAt);
  triggerSync(Number(orderId), tokenHash);
  return { expiresAt };
}

function onOrderClosed(orderId) {
  const order = repo.getOrder(Number(orderId));
  if (!order || (!order.tracking_token_hash && !order.tracking_token)) return false;
  const postDays = getPostDeliveryDays();
  const targetMs = Date.now() + (postDays * DAY_MS);
  const existingMs = order.tracking_expires_at ? Date.parse(String(order.tracking_expires_at)) : NaN;
  const finalMs = Number.isFinite(existingMs) ? Math.min(existingMs, targetMs) : targetMs;
  repo.setTrackingExpiry(order.id, new Date(finalMs).toISOString());
  triggerSync(order.id, order.tracking_token_hash);
  return true;
}

function triggerSync(orderId, tokenHashOverride = null) {
  const rawOrder = repo.getOrder(Number(orderId));
  if (!rawOrder || (!rawOrder.tracking_token_hash && !rawOrder.tracking_token)) return;
  const tokenHash = tokenHashOverride || rawOrder.tracking_token_hash || sha256Hex(rawOrder.tracking_token);
  try {
    if (localTrackingServer.notifyTokenUpdated && !repo.isTrackingRowExpired(rawOrder)) {
      localTrackingServer.notifyTokenUpdated(tokenHash, () => buildSnapshot(rawOrder.id));
    }
  } catch { /* ignore local SSE failures */ }
  publishOne(rawOrder.id).catch(() => {});
}

// ---- publishing ----
const inFlightPublishes = new Map();

async function _publishOne(orderId, { force = false } = {}) {
  const base = baseUrl();
  if (!base) return false;
  const order = repo.getOrder(orderId);
  const token = resolveStoredToken(order);
  if (!token) return false;
  if (repo.isTrackingRowExpired(order)) {
    await revokeLink(order.id).catch(() => false);
    return false;
  }
  const data = buildSnapshot(order.id);
  const hash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
  if (!force && hash === order.tracking_hash) return false;

  const res = await fetch(`${base}/api/track/${token}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...credentials(), data }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`tracking publish failed (${res.status})`);
  repo.setTrackingHash(order.id, hash);
  return true;
}

function publishOne(orderId, opts = {}) {
  const key = Number(orderId);
  if (!opts.force && inFlightPublishes.has(key)) {
    return inFlightPublishes.get(key);
  }
  const task = _publishOne(key, opts).finally(() => {
    if (inFlightPublishes.get(key) === task) inFlightPublishes.delete(key);
  });
  inFlightPublishes.set(key, task);
  return task;
}

// The workshop stops sharing: the page disappears from the Worker, and the next link is a new one.
async function revokeLink(orderId) {
  const order = repo.getOrder(Number(orderId));
  if (!order) throw new Error('أمر الشغل غير موجود');
  const token = resolveStoredToken(order);
  const tokenHash = order.tracking_token_hash || (token ? sha256Hex(token) : null);
  if (!tokenHash) return true;
  const base = baseUrl();
  if (base && token) {
    let res;
    try {
      res = await fetch(`${base}/api/track/${token}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(credentials()), signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error('تعذر الوصول للخادم لإلغاء الرابط. اتأكد من الإنترنت وحاول تاني');
    }
    // 403/404: already gone or not ours any more; either way the link is dead for the customer
    if (!res.ok && res.status !== 404) throw new Error(`تعذر إلغاء الرابط (${res.status})`);
  }
  repo.clearTrackingToken(order.id);
  try { localTrackingServer.notifyTokenRevoked?.(tokenHash); } catch { /* ignore */ }
  return true;
}

function recordCustomerDecision(orderId, decision) {
  const { transactionOf } = require('../database/transaction');
  const customerActor = { id: null, name: 'العميل (صفحة المتابعة)', source: 'customer' };
  const order = repo.getOrder(Number(orderId));
  if (!order || order.status !== 'awaiting_approval') return false;
  if (decision === 'approve') {
    transactionOf(db).wrap(() => {
      workshop.setStatus(order.id, 'in_progress', { actor: customerActor });
      repo.insertEvent(order.id, 'note', null, 'وافق العميل على العرض\nمن صفحة المتابعة');
    })();
  } else if (decision === 'decline') {
    const inserted = transactionOf(db).wrap(() => {
      const latest = db.prepare('SELECT kind, note FROM work_order_events WHERE work_order_id = ? ORDER BY id DESC LIMIT 1').get(order.id);
      if (latest?.kind === 'note' && String(latest.note || '').startsWith('العميل رفض العرض')) return false;
      repo.insertEvent(order.id, 'note', null, 'العميل رفض العرض أو طلب تعديله\nهنتواصل معاك');
      return true;
    })();
    if (!inserted) return true;
  } else {
    return false;
  }
  try {
    require('./notifications.service').notify({
      type: 'workshop_approval_answer', title: decision === 'approve' ? 'العميل وافق على العرض' : 'العميل رفض العرض',
      message: `${order.order_number} · ${order.customer_name}`, linkPage: 'work-orders', dedupeKey: `wo_answer:${order.id}:${decision}`,
    });
  } catch { /* a missing notification never blocks the answer */ }
  triggerSync(order.id);
  return true;
}

// What the customer answered on the page while the order waited for approval.
async function applyDecision(orderId) {
  const base = baseUrl();
  const order = repo.getOrder(orderId);
  const token = resolveStoredToken(order);
  if (!base || !token || order.status !== 'awaiting_approval') return null;
  const call = (extra) => fetch(`${base}/api/track/${token}/decision`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...credentials(), ...extra }), signal: AbortSignal.timeout(15_000),
  });
  const res = await call({});
  if (!res.ok) throw new Error(`tracking decision failed (${res.status})`);
  const { decision } = await res.json();
  if (!decision) return null;
  recordCustomerDecision(order.id, decision);
  await call({ consume: true }); // confirm only after it was applied: a crash in between just re-applies the same answer
  return decision;
}

let running = false;
async function publishPending() {
  if (running) return;
  running = true;
  try {
    for (const row of repo.listTrackedOrders()) {
      if (repo.isTrackingRowExpired(row)) {
        try { await revokeLink(row.id); } catch { /* retry next round */ }
        continue;
      }
      try { await publishOne(row.id); } catch { /* offline or server down: the next round retries */ }
      try { await applyDecision(row.id); } catch { /* same */ }
    }
  } finally {
    running = false;
  }
}

function start() {
  localTrackingServer.ensureStarted().catch(() => {});
  const timer = setInterval(publishPending, PUBLISH_EVERY_MS);
  timer.unref?.();
  setTimeout(publishPending, 3000).unref?.();
}

// ---- what the workshop adds for the customer ----
function addUpdate(orderId, data = {}) {
  const { value, replayed } = workshop.withIdempotencyMeta('add_update', data.idempotencyKey, Number(orderId), () => {
    const order = workshop.getOrder(orderId);
    const title = text(data.title, 80);
    if (!title) throw new Error('اكتب عنوان التحديث');
    const note = text(data.note, 200);
    repo.insertEvent(order.id, 'note', null, note ? `${title}\n${note}` : title);
    return buildSnapshot(order.id).timeline;
  });
  if (!replayed) triggerSync(Number(orderId));
  return value;
}

function addPhoto(orderId, data = {}) {
  const order = workshop.getOrder(orderId);
  if (!['before', 'after'].includes(data.phase)) throw new Error('نوع الصورة غير صالح');
  if (typeof data.data !== 'string' || !DATA_URL.test(data.data) || data.data.length > MAX_PHOTO_CHARS) throw new Error('الصورة غير صالحة أو كبيرة');
  if (repo.countPhotos(order.id) >= MAX_PHOTOS) throw new Error(`الحد الأقصى ${MAX_PHOTOS} صور لكل أمر`);
  repo.insertPhoto(order.id, data.phase, text(data.caption, 120) || null, data.data);
  triggerSync(order.id);
  return repo.listPhotos(order.id).map(({ id, phase, caption }) => ({ id, phase, caption }));
}

function removePhoto(id) {
  const photoRow = db.prepare('SELECT work_order_id FROM work_order_photos WHERE id = ?').get(Number(id));
  repo.deletePhoto(Number(id));
  if (photoRow?.work_order_id) triggerSync(photoRow.work_order_id);
  return true;
}

function listPhotos(orderId) {
  return repo.listPhotos(workshop.getOrder(orderId).id).map((p) => ({ id: p.id, phase: p.phase, caption: p.caption, src: p.data }));
}

function setLineDone(lineId, done) {
  const line = repo.getLine(Number(lineId));
  if (repo.setLineDone(Number(lineId), !!done) !== 1) throw new Error('البند غير موجود');
  if (line?.work_order_id) triggerSync(line.work_order_id);
  return true;
}

module.exports = { buildSnapshot, getPreviewHtml, getTrackingEndpoints, setTrackingEndpoints, getLink, getLinkWithQr, setTrackingExpiry, onOrderClosed, triggerSync, revokeLink, recordCustomerDecision, applyDecision, publishOne, publishPending, start, addUpdate, addPhoto, removePhoto, listPhotos, setLineDone };
