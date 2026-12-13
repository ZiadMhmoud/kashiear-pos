// Desktop side of cloud sync: push every new or changed syncable row to the
// online central server so the mobile admin app can read it.
//
// Progress is a cursor per table on (updated_at, uuid), not a per-row flag:
// sales, sale_items and returns are append-only ledgers whose guards refuse
// row updates, so they cannot be marked as sent. Rows from the current second
// are left for the next run, because a later write in that same second could
// get a uuid that sorts before the cursor and be skipped.
// The server upserts by uuid and keeps the newest copy, so sending a row twice
// (a crash between the push and the cursor move) is harmless.
//
// Certificate pinning is opt-in (security/spkiPin.js): the owner confirms the server's public key in settings and from
// then on only a chain containing that key (the server's own or its issuing CA) is accepted. Left off, it is plain
// CA-verified HTTPS, because a tunnel whose key rotates would otherwise stop every sync until someone re-pinned.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { app } = require('electron');
const { db } = require('../database/db');
const { guardedFetch } = require('./circuitBreaker.service');
const { SYNC_TABLES, SYNC_EXCLUDED_COLUMNS } = require('../database/migrations/syncMetadata');
const { encryptSecret, decryptSecret } = require('../security/vault');
const spkiPin = require('../security/spkiPin');

const BATCH_ROWS = 200;
const BATCH_BYTES = 1.5 * 1024 * 1024;
const KEY = /^fsk_[A-Za-z0-9_-]{43}$/;
const SKIPPED_COLUMNS = new Set(['is_synced', 'synced_at']);
const SQLITE_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;
// Deleted rows (see ensureDeleteTombstones); pushed last, after the rows themselves.
const TOMBSTONES = 'sync_tombstones';

// Picture columns: the file is uploaded once by content hash and the record carries "cloud-file:<sha256>" instead of a local path.
const FILE_COLUMNS = { products: ['image_path'], users: ['profile_image'] };
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

const status = { lastRunAt: null, lastSuccessAt: null, lastError: null, lastPushed: 0 };
let running = null;
// Bumped by configure(): a run started with the old server stops before moving any cursor.
let configVersion = 0;

function configPath() {
  return path.join(app.getPath('userData'), 'cloud-sync.json');
}

function readConfig() {
  try {
    const stored = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    const pins = Array.isArray(stored.pins) ? stored.pins.filter(spkiPin.isValidPin) : [];
    return { baseUrl: stored.baseUrl || '', deviceKey: decryptSecret(stored.deviceKey) || '', pins };
  } catch (error) {
    if (error.code === 'ENOENT') return { baseUrl: '', deviceKey: '', pins: [] };
    throw new Error(`تعذر قراءة إعداد المزامنة السحابية: ${error.message}`);
  }
}

function validateBaseUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || '').trim());
  } catch {
    throw new Error('عنوان خادم المزامنة غير صالح');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password
    || (parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error('المزامنة السحابية تتطلب عنوان HTTPS مثل https://cloud.example.com');
  }
  return parsed.origin;
}

/** Save { baseUrl, deviceKey }, or pass null to turn sync off. The key is stored encrypted. */
function configure(value, database = db) {
  configVersion += 1;
  if (!value) {
    fs.rmSync(configPath(), { force: true });
    return getStatus();
  }
  const baseUrl = validateBaseUrl(value.baseUrl);
  const deviceKey = String(value.deviceKey || '').trim();
  if (!KEY.test(deviceKey)) throw new Error('مفتاح مزامنة الجهاز غير صالح');
  // A pin belongs to one server: keep it when only the key changes, drop it when the address does.
  const previous = readConfig();
  const pins = previous.baseUrl === baseUrl ? previous.pins : [];
  writeConfig({ baseUrl, deviceKey, pins });
  // A new server or device starts empty, so send everything again (the server upserts, repeats are harmless).
  if (hasTable(database, 'sync_cursors')) database.exec('DELETE FROM sync_cursors');
  if (hasTable(database, 'sync_files_sent')) database.exec('DELETE FROM sync_files_sent');
  return getStatus();
}

function writeConfig({ baseUrl, deviceKey, pins }) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify({ baseUrl, deviceKey: encryptSecret(deviceKey), pins }), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function getStatus() {
  const { baseUrl, deviceKey, pins } = readConfig();
  return { configured: Boolean(baseUrl && deviceKey), baseUrl, pinned: pins.length > 0, running: Boolean(running), ...status };
}

/** What the server presents now, so the owner can confirm it before pinning. */
async function inspectCertificate() {
  const { baseUrl } = readConfig();
  if (!baseUrl) throw new Error('اضبط خادم المزامنة أولًا');
  return spkiPin.inspectServer(baseUrl);
}

/** Pin the server's current key (leaf and issuer), or pass false to go back to plain CA-verified HTTPS. */
async function setPin(enabled) {
  const config = readConfig();
  if (!config.baseUrl || !config.deviceKey) throw new Error('اضبط خادم المزامنة أولًا');
  const pins = enabled ? Object.values(await inspectCertificate()).filter(spkiPin.isValidPin) : [];
  writeConfig({ ...config, pins });
  return getStatus();
}

/** The fetch to use for this config: pinned when the owner turned pinning on, otherwise the default. */
function fetchFor(config) {
  return config.pins?.length ? spkiPin.makePinnedFetch(config.pins) : undefined;
}

/** A network failure as the error to throw; a pin mismatch stops sync loudly instead of looking like "no internet". */
function networkError(error, fallback) {
  if (error.code !== 'CERT_PIN_MISMATCH') return new Error(fallback);
  const message = 'شهادة خادم المزامنة اتغيّرت عن المثبّتة. لو انت غيّرت السيرفر أو جددت الشهادة، أعد التثبيت من الإعدادات؛ وإلا فالاتصال ممكن يكون مخترق.';
  try {
    require('./notifications.service').notify({
      type: 'warning', title: 'المزامنة السحابية متوقفة', message, linkPage: 'settings', dedupeKey: 'cloudSync:pin-mismatch',
    });
  } catch { /* a notification must never fail the sync */ }
  return new Error(message);
}

function ensureCursorTable(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS sync_cursors (
      table_name TEXT PRIMARY KEY,
      updated_at TEXT NOT NULL,
      uuid TEXT NOT NULL
    )
  `);
  database.exec('CREATE TABLE IF NOT EXISTS sync_files_sent (sha256 TEXT PRIMARY KEY)');
}

/** The picture a column points at as { buffer, mime }, or null when it is missing, outside the images folder, or too big. */
function readPicture(value) {
  const inline = DATA_URL.exec(value);
  if (inline) {
    const buffer = Buffer.from(inline[2], 'base64');
    return buffer.length <= MAX_FILE_BYTES ? { buffer, mime: inline[1] } : null;
  }
  const mime = IMAGE_MIME[path.extname(value).toLowerCase()];
  if (!mime) return null;
  try {
    const dir = path.resolve(app.getPath('userData'), 'images');
    const file = path.resolve(value);
    const relative = path.relative(dir, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    if (fs.statSync(file).size > MAX_FILE_BYTES) return null;
    return { buffer: fs.readFileSync(file), mime };
  } catch {
    return null;
  }
}

/** Upload pictures the cloud does not have yet and swap each local path for its hash reference. */
async function attachFiles(database, config, table, records) {
  const columns = FILE_COLUMNS[table];
  if (!columns) return;
  const sent = database.prepare('SELECT 1 FROM sync_files_sent WHERE sha256 = ?');
  const markSent = database.prepare('INSERT OR IGNORE INTO sync_files_sent (sha256) VALUES (?)');
  for (const record of records) {
    for (const column of columns) {
      const value = record.data[column];
      if (typeof value !== 'string' || value === '' || value.startsWith('cloud-file:')) continue;
      const picture = readPicture(value);
      if (!picture) { record.data[column] = null; continue; } // a local path means nothing in the cloud
      const sha256 = crypto.createHash('sha256').update(picture.buffer).digest('hex');
      if (!sent.get(sha256)) {
        const accepted = await uploadFile(config, { sha256, mime: picture.mime, data: picture.buffer.toString('base64') });
        if (!accepted) { record.data[column] = null; continue; }
        markSent.run(sha256);
      }
      record.data[column] = `cloud-file:${sha256}`;
    }
  }
}

async function uploadFile(config, body) {
  let response;
  try {
    response = await guardedFetch(`${config.baseUrl}/api/sync/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.deviceKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    }, fetchFor(config));
  } catch (error) {
    throw networkError(error, 'تعذر رفع صورة لخادم المزامنة، وهيتعاد الرفع تلقائيًا');
  }
  if (response.ok) return true;
  const failure = await response.json().catch(() => ({}));
  const message = failure.error?.message || (typeof failure.error === 'string' && failure.error) || `رفض خادم المزامنة الصورة (${response.status})`;
  if (response.status === 401 || response.status === 402) warnKeyRejected(message);
  // A file the server will never accept must not block every later row: only temporary failures stop the run.
  if (response.status >= 500 || [401, 402, 408, 429].includes(response.status)) throw new Error(message);
  return false;
}

function hasTable(database, name) {
  return Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

/** SQLite CURRENT_TIMESTAMP text ("YYYY-MM-DD HH:MM:SS", UTC) to ISO, or null when unreadable. */
function toIso(value) {
  const text = String(value || '');
  const time = Date.parse(text.includes('T') ? text : `${text.replace(' ', 'T')}Z`);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function toRecord(table, row) {
  const data = {};
  for (const [column, value] of Object.entries(row)) {
    if (SKIPPED_COLUMNS.has(column) || SYNC_EXCLUDED_COLUMNS[table]?.includes(column)) continue;
    // Blobs (images, files) are not sent: they would bloat every push.
    if (Buffer.isBuffer(value)) data[column] = null;
    // SQLite datetimes are UTC without a zone; send ISO so the server reads them as UTC.
    else if (typeof value === 'string' && SQLITE_DATETIME.test(value)) data[column] = toIso(value);
    else data[column] = value;
  }
  const updatedAt = toIso(row.updated_at);
  return updatedAt ? { table, uuid: row.uuid, updated_at: updatedAt, data } : null;
}

function toTombstone(row) {
  const updatedAt = toIso(row.updated_at);
  return updatedAt ? { table: row.table_name, uuid: row.uuid, updated_at: updatedAt, deleted: true, data: {} } : null;
}

async function push(config, records) {
  const { baseUrl, deviceKey } = config;
  const body = zlib.gzipSync(Buffer.from(JSON.stringify({ records }), 'utf8'));
  let response;
  try {
    response = await guardedFetch(`${baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        Authorization: `Bearer ${deviceKey}`,
      },
      body,
      signal: AbortSignal.timeout(30_000),
    }, fetchFor(config));
  } catch (error) {
    // fetch only rejects for network problems; the cursor stays put, so the next run retries
    if (error.name === 'TimeoutError') throw new Error('خادم المزامنة اتأخر في الرد، وهيتعاد الرفع تلقائيًا');
    throw networkError(error, 'تعذر الوصول لخادم المزامنة (مفيش نت؟)، وهيتعاد الرفع تلقائيًا');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    // erp-api answers { error: { code, message } }; older servers sent a plain string
    const message = body.error?.message || (typeof body.error === 'string' && body.error) || `رفض خادم المزامنة الدفعة (${response.status})`;
    // A revoked or wrong device key never fixes itself, and the settings card is the only
    // other place it shows, so say it once instead of failing quietly every minute.
    if (response.status === 401 || response.status === 402) warnKeyRejected(message);
    throw new Error(message);
  }
}

function warnKeyRejected(message) {
  try {
    require('./notifications.service').notify({
      type: 'warning',
      title: 'المزامنة السحابية متوقفة',
      message: `${message} افتح الإعدادات وحدّث مفتاح الجهاز.`,
      linkPage: 'settings',
      dedupeKey: 'cloudSync:key-rejected',
    });
  } catch { /* a notification must never fail the sync */ }
}

async function syncTable(database, table, config, version) {
  const cursorRow = database.prepare('SELECT updated_at, uuid FROM sync_cursors WHERE table_name = ?').get(table);
  let cursor = cursorRow || { updated_at: '', uuid: '' };
  const select = database.prepare(table === TOMBSTONES ? `
    SELECT table_name, uuid, deleted_at AS updated_at FROM ${TOMBSTONES}
    WHERE deleted_at < datetime('now', '-1 second')
      AND (deleted_at > @updated_at OR (deleted_at = @updated_at AND uuid > @uuid))
    ORDER BY deleted_at, uuid
    LIMIT ${BATCH_ROWS}
  ` : `
    SELECT * FROM ${table}
    WHERE uuid IS NOT NULL AND updated_at IS NOT NULL
      AND updated_at < datetime('now', '-1 second')
      AND (updated_at > @updated_at OR (updated_at = @updated_at AND uuid > @uuid))
    ORDER BY updated_at, uuid
    LIMIT ${BATCH_ROWS}
  `);
  const saveCursor = database.prepare(`
    INSERT INTO sync_cursors (table_name, updated_at, uuid) VALUES (?, ?, ?)
    ON CONFLICT(table_name) DO UPDATE SET updated_at = excluded.updated_at, uuid = excluded.uuid
  `);

  let pushed = 0;
  for (;;) {
    const rows = select.all(cursor);
    if (rows.length === 0) return pushed;
    const records = [];
    let bytes = 0;
    let last = null;
    for (const row of rows) {
      const record = table === TOMBSTONES ? toTombstone(row) : toRecord(table, row);
      const size = record ? Buffer.byteLength(JSON.stringify(record)) : 0;
      if (records.length > 0 && bytes + size > BATCH_BYTES) break;
      if (record) records.push(record);
      bytes += size;
      last = row;
    }
    await attachFiles(database, config, table, records);
    if (records.length > 0) await push(config, records);
    if (version !== configVersion) return null;
    cursor = { updated_at: last.updated_at, uuid: last.uuid };
    saveCursor.run(table, cursor.updated_at, cursor.uuid);
    pushed += records.length;
  }
}

async function runSync(database) {
  const version = configVersion;
  const config = readConfig();
  if (!config.baseUrl || !config.deviceKey) return { skipped: true };
  status.lastRunAt = new Date().toISOString();
  try {
    ensureCursorTable(database);
    let pushed = 0;
    for (const table of [...SYNC_TABLES, TOMBSTONES]) {
      if (!hasTable(database, table)) continue;
      const count = await syncTable(database, table, config, version);
      // The server changed mid-run: stop here and let the next run start over with the new one.
      if (count === null) return { pushed, restarted: true };
      pushed += count;
    }
    Object.assign(status, { lastSuccessAt: new Date().toISOString(), lastError: null, lastPushed: pushed });
    return { pushed };
  } catch (error) {
    status.lastError = error.message;
    throw error;
  }
}

/** Push everything new since the last run. Overlapping calls share one run. */
function syncOnce(database = db) {
  if (!running) running = runSync(database).finally(() => { running = null; });
  return running;
}

let debounceTimer = null;
function triggerSyncDebounced(delayMs = 2000) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    syncOnce().catch(() => {});
  }, delayMs);
  if (debounceTimer && debounceTimer.unref) debounceTimer.unref();
}

// التزامن التلقائي الفوري فور إنشاء فاتورة جديدة أو حفظ عميل
try {
  const eventBus = require('./eventBus.service');
  eventBus.on('sale:created', () => triggerSyncDebounced(1500));
  eventBus.on('customer:saved', () => triggerSyncDebounced(3000));
} catch {}

module.exports = {
  fetchFor,
  networkError,
  inspectCertificate,
  setPin,
  readConfig, configure, getStatus, syncOnce, triggerSyncDebounced, toIso };
