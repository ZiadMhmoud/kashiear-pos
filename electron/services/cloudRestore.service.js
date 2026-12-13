// Restore a lost shop's data from the cloud onto a replacement device.
//
// Safety rules (this overwrites the local database, so they are strict):
// - Only a database with no business data runs it: no sales, products, customers or shifts, and at most the
//   one owner account the setup wizard just created. Anything else is refused before a single row is touched.
// - Everything is applied in one transaction; a failure leaves the database exactly as it was.
// - Passwords never travel to the cloud, so none can come back. The signed-in owner keeps their own password
//   (and recovery key) on the cloud account with the same username; every other employee gets an unusable password
//   and must be given a new one by the owner.
// - Every session is ended afterwards: user ids can now point at different people.
// Covered: the tables cloud sync uploads (sales, products, customers, shifts, employees...). Settings, invoice
// numbering and the sector modules (CRM, legal, salon...) are not in the cloud and are not restored.
//
// shortcut: all rows are held in memory before they are applied (fine for a shop; stream to a temp table for millions of rows).
// shortcut: stock goes to the default warehouse; a shop that split stock across warehouses must re-split it by hand.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app } = require('electron');
const { db } = require('../database/db');
const { guardedFetch } = require('./circuitBreaker.service');
const { SYNC_TABLES } = require('../database/migrations/syncMetadata');
const cloudSync = require('./cloudSync.service');

const PAGE = 500;
const FILE_REF = /^cloud-file:([0-9a-f]{64})$/;
const FILE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const FILE_COLUMNS = { products: ['image_path'], users: ['profile_image'] };
// The cloud stores whole-second UTC times as ISO with .000Z; SQLite and the app's string comparisons expect "YYYY-MM-DD HH:MM:SS".
const WHOLE_SECOND_ISO = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})\.000Z$/;

const count = (database, table) => database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const hasTable = (database, name) => Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

function assertRestorable(database) {
  for (const table of ['sales', 'products', 'customers', 'shifts']) {
    if (hasTable(database, table) && count(database, table) > 0) {
      throw new Error('الاسترجاع متاح فقط على جهاز جديد فاضي: يوجد بيانات بالفعل في هذا الجهاز');
    }
  }
  if (count(database, 'users') > 1) throw new Error('الاسترجاع متاح فقط على جهاز جديد: يوجد أكثر من مستخدم بالفعل');
}

async function getJson(config, route) {
  const response = await guardedFetch(`${config.baseUrl}${route}`, {
    headers: { Authorization: `Bearer ${config.deviceKey}` },
    signal: AbortSignal.timeout(30_000),
  }, cloudSync.fetchFor(config)).catch((error) => { throw cloudSync.networkError(error, 'تعذر الوصول لخادم المزامنة (مفيش نت؟)'); });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error?.message || (typeof body.error === 'string' && body.error) || `رفض خادم المزامنة الطلب (${response.status})`);
  }
  return body;
}

async function pullTable(config, table) {
  const rows = [];
  let after = '';
  for (;;) {
    const body = await getJson(config, `/api/sync/pull?table=${table}&limit=${PAGE}${after}`);
    rows.push(...body.records);
    if (!body.hasMore || body.records.length === 0) return rows;
    const last = body.records[body.records.length - 1];
    after = `&after=${encodeURIComponent(last.updated_at)}&after_uuid=${last.uuid}`;
  }
}

/** Download the pictures the rows point at into userData/images and swap each reference for the local path. */
async function fetchPictures(config, table, rows, sentHashes) {
  const columns = FILE_COLUMNS[table];
  if (!columns) return;
  const dir = path.join(app.getPath('userData'), 'images');
  for (const row of rows) {
    for (const column of columns) {
      const match = FILE_REF.exec(String(row.data[column] || ''));
      if (!match) { if (row.data[column]) row.data[column] = null; continue; }
      const sha = match[1];
      try {
        const response = await guardedFetch(`${config.baseUrl}/api/sync/files/${sha}`, {
          headers: { Authorization: `Bearer ${config.deviceKey}` },
          signal: AbortSignal.timeout(30_000),
        }, cloudSync.fetchFor(config));
        const ext = FILE_EXT[String(response.headers.get('content-type') || '').split(';')[0]];
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!response.ok || !ext || crypto.createHash('sha256').update(bytes).digest('hex') !== sha) throw new Error('bad file');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${sha}.${ext}`);
        fs.writeFileSync(file, bytes);
        row.data[column] = file;
        sentHashes.add(sha);
      } catch {
        row.data[column] = null; // a missing picture must not stop the restore
      }
    }
  }
}

function toLocalValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const m = WHOLE_SECOND_ISO.exec(value);
    return m ? `${m[1]} ${m[2]}` : value;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function insertRows(database, table, rows) {
  const local = database.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const cache = new Map();
  for (const row of rows) {
    const columns = local.filter((c) => Object.hasOwn(row.data, c));
    const key = columns.join(',');
    if (!cache.has(key)) {
      cache.set(key, database.prepare(
        `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
      ));
    }
    cache.get(key).run(columns.map((c) => toLocalValue(row.data[c])));
  }
}

// Passwords are not in the cloud: keep the signed-in owner's own, lock everyone else until the owner resets them.
function prepareUsers(database, rows) {
  const owner = database.prepare('SELECT username, password_hash, recovery_key_hash FROM users ORDER BY id LIMIT 1').get();
  const admins = rows.filter((r) => r.data.role === 'admin');
  if (admins.length === 0) throw new Error('لا يوجد حساب مدير في بيانات السحابة، لا يمكن الاسترجاع');
  const same = owner && admins.find((r) => String(r.data.username).toLowerCase() === owner.username.toLowerCase());
  if (owner && !same) {
    throw new Error(`حساب المدير الحالي (${owner.username}) غير موجود في السحابة. سجّل الدخول باسم أحد المديرين: ${admins.map((r) => r.data.username).join('، ')}`);
  }
  for (const row of rows) {
    const isOwner = row === same;
    row.data.password_hash = isOwner ? owner.password_hash : `!restored:${crypto.randomBytes(24).toString('hex')}`;
    row.data.recovery_key_hash = isOwner ? owner.recovery_key_hash : null;
    row.data.force_password_change = isOwner ? 0 : 1;
  }
}

function rebuildWarehouseStock(database) {
  const warehouse = database.prepare('SELECT id FROM warehouses ORDER BY is_default DESC, id LIMIT 1').get();
  if (!warehouse) return;
  // The stock triggers recompute product_variants.stock_quantity from warehouse_stock, so it must hold the restored quantities.
  database.prepare(`
    INSERT OR REPLACE INTO warehouse_stock (warehouse_id, variant_id, quantity)
    SELECT ?, id, stock_quantity FROM product_variants WHERE stock_quantity > 0
  `).run(warehouse.id);
}

function markSynced(database, byTable, sentHashes) {
  database.exec('DELETE FROM sync_tombstones');
  const save = database.prepare(`
    INSERT INTO sync_cursors (table_name, updated_at, uuid) VALUES (?, ?, ?)
    ON CONFLICT(table_name) DO UPDATE SET updated_at = excluded.updated_at, uuid = excluded.uuid
  `);
  for (const [table, rows] of byTable) {
    if (rows.length === 0) continue;
    const last = rows.map((r) => ({ at: toLocalValue(r.data.updated_at || r.updated_at), uuid: r.uuid }))
      .sort((a, b) => (a.at === b.at ? (a.uuid < b.uuid ? -1 : 1) : (a.at < b.at ? -1 : 1))).pop();
    save.run(table, last.at, last.uuid);
  }
  const sent = database.prepare('INSERT OR IGNORE INTO sync_files_sent (sha256) VALUES (?)');
  for (const sha of sentHashes) sent.run(sha);
}

async function restoreFromCloud(database = db) {
  const config = cloudSync.readConfig();
  if (!config.baseUrl || !config.deviceKey) throw new Error('اضبط خادم المزامنة ومفتاح الجهاز أولًا');
  assertRestorable(database);

  const byTable = new Map();
  const sentHashes = new Set();
  for (const table of SYNC_TABLES) {
    if (!hasTable(database, table)) continue;
    const rows = await pullTable(config, table);
    await fetchPictures(config, table, rows, sentHashes);
    byTable.set(table, rows);
  }
  const total = [...byTable.values()].reduce((sum, rows) => sum + rows.length, 0);
  if (total === 0) throw new Error('لا توجد بيانات في السحابة لاسترجاعها');

  // Re-check: the database may have changed while the download ran.
  assertRestorable(database);
  prepareUsers(database, byTable.get('users') || []);

  // Foreign keys off: rows arrive in any order, and the append-only ledger guards only act while they are on.
  database.pragma('foreign_keys = OFF');
  try {
    database.transaction(() => {
      database.exec('DELETE FROM users');
      for (const [table, rows] of byTable) insertRows(database, table, rows);
      rebuildWarehouseStock(database);
      markSynced(database, byTable, sentHashes);
    })();
    const orphans = database.pragma('foreign_key_check').length;
    require('./session.service').rotateSecret();
    return {
      restored: Object.fromEntries([...byTable].map(([table, rows]) => [table, rows.length]).filter(([, n]) => n > 0)),
      total,
      orphanRows: orphans,
      requiresRelogin: true,
    };
  } finally {
    database.pragma('foreign_keys = ON');
  }
}

module.exports = { restoreFromCloud, assertRestorable };
