// Server side of cloud sync: a shop's desktop pushes its rows here and the
// central server keeps one copy per (device, table, uuid) as JSON. The rows are
// not mapped into the central POS tables on purpose: local integer ids collide
// across shops, and the mobile admin only needs to read them.
//
// Each desktop authenticates with its own device key (issued by an admin, bound
// to one branch, revocable). Only the key's sha256 is stored. Rows are scoped to
// the device, so one shop's key can never overwrite another shop's rows.
const crypto = require('node:crypto');

// Must match SYNC_TABLES in electron/database/migrations/syncMetadata.js (a test checks).
const SYNC_TABLES = [
  'sales', 'sale_items', 'products', 'product_variants', 'customers', 'returns', 'shifts', 'orders',
  'order_items', 'customer_payments', 'suppliers', 'supplier_payments', 'purchases', 'purchase_items',
  'inventory_movements', 'shift_expenses',
  'users', 'categories', 'branches', 'warehouses', 'system_roles', 'role_permissions',
  'business_profiles', 'attendance_records', 'cashier_audit_logs',
];
// Secrets are never stored in the cloud, even if a client sends them (must match SYNC_EXCLUDED_COLUMNS; a test checks).
const EXCLUDED_COLUMNS = { users: ['password_hash', 'recovery_key_hash'] };
const MAX_RECORDS = 500;
const MAX_FUTURE_MS = 5 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^fsk_[A-Za-z0-9_-]{43}$/;

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS sync_devices (
    id SERIAL PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    created_by BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ
  );
  -- Subscription end for older tables; NULL means no end date.
  ALTER TABLE sync_devices ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
  CREATE TABLE IF NOT EXISTS sync_records (
    device_id INTEGER NOT NULL REFERENCES sync_devices(id) ON DELETE CASCADE,
    table_name TEXT NOT NULL,
    uuid UUID NOT NULL,
    branch_id INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (device_id, table_name, uuid)
  );
  -- Photos (product pictures, employee photos), one copy per device and content hash.
  CREATE TABLE IF NOT EXISTS sync_files (
    device_id INTEGER NOT NULL REFERENCES sync_devices(id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (device_id, sha256)
  );
  CREATE INDEX IF NOT EXISTS idx_sync_records_branch_table_updated
    ON sync_records (branch_id, table_name, updated_at);
  -- Reports join rows by their local ids, which are only unique per device.
  CREATE INDEX IF NOT EXISTS idx_sync_records_local_id
    ON sync_records (device_id, table_name, (data->>'id'));
  CREATE INDEX IF NOT EXISTS idx_sync_records_sale_id
    ON sync_records (device_id, table_name, (data->>'sale_id'));
`;

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function hashKey(key) {
  return crypto.createHash('sha256').update(key).digest('hex');
}

function newDeviceKey() {
  return `fsk_${crypto.randomBytes(32).toString('base64url')}`;
}

/** Device key from "Authorization: Bearer fsk_..." or null. */
function readDeviceKey(req) {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
  return match && KEY.test(match[1]) ? match[1] : null;
}

/**
 * Check a push body and return the rows to store, one per (table, uuid), newest wins.
 * Throws a 400 error on anything malformed so a broken client fails loudly.
 */
function validateBatch(body, now = Date.now()) {
  const records = body?.records;
  if (!Array.isArray(records) || records.length === 0 || records.length > MAX_RECORDS) {
    throw badRequest(`records يجب أن تكون قائمة من 1 إلى ${MAX_RECORDS} صف`);
  }
  const byKey = new Map();
  for (const record of records) {
    const { table, uuid, updated_at: updatedAt, data, deleted } = record || {};
    if (!SYNC_TABLES.includes(table)) throw badRequest(`جدول غير مسموح بمزامنته: ${table}`);
    if (typeof uuid !== 'string' || !UUID.test(uuid)) throw badRequest('uuid غير صالح');
    const time = Date.parse(updatedAt);
    if (typeof updatedAt !== 'string' || Number.isNaN(time)) throw badRequest('updated_at غير صالح');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw badRequest('data يجب أن تكون كائن');
    // A device clock far in the future would make that row win every later
    // update, so a timestamp ahead of the server is pulled back to now.
    const clamped = Math.min(time, now + MAX_FUTURE_MS);
    const key = `${table}:${uuid.toLowerCase()}`;
    const safeData = { ...data };
    for (const column of EXCLUDED_COLUMNS[table] || []) delete safeData[column];
    const previous = byKey.get(key);
    if (!previous || previous.time <= clamped) {
      byKey.set(key, { table, uuid: uuid.toLowerCase(), time: clamped, data: safeData, deleted: deleted === true });
    }
  }
  return [...byKey.values()].map(({ table, uuid, time, data, deleted }) => ({
    table, uuid, updated_at: new Date(time).toISOString(), data, ...(deleted ? { deleted: true } : {}),
  }));
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
// Allowed picture types and the first bytes each must start with (the claimed type is never trusted).
const FILE_TYPES = {
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'image/jpeg': (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

/** Check an uploaded picture { sha256, mime, data(base64) } and return { sha256, mime, buffer }. Throws 400. */
function validateFile(body) {
  const { sha256, mime, data } = body || {};
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) throw badRequest('sha256 غير صالح');
  if (!Object.hasOwn(FILE_TYPES, mime)) throw badRequest('نوع الملف غير مسموح (png و jpeg و webp فقط)');
  if (typeof data !== 'string' || data.length > Math.ceil(MAX_FILE_BYTES * 4 / 3) + 4) throw badRequest('الملف كبير (2MB كحد أقصى)');
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_FILE_BYTES) throw badRequest('الملف كبير (2MB كحد أقصى)');
  if (!FILE_TYPES[mime](buffer)) throw badRequest('محتوى الملف لا يطابق نوعه');
  if (crypto.createHash('sha256').update(buffer).digest('hex') !== sha256) throw badRequest('بصمة الملف لا تطابق محتواه');
  return { sha256, mime, buffer };
}

async function storeFile(query, device, file) {
  await query(
    `INSERT INTO sync_files (device_id, sha256, mime, size, data) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (device_id, sha256) DO NOTHING`,
    [device.id, file.sha256, file.mime, file.buffer.length, file.buffer]
  );
  return { stored: true };
}

/** A picture by hash; when branchId is given only that branch's devices are searched. */
async function readFile(query, sha256, branchId = null) {
  if (!SHA256.test(sha256)) return null;
  const result = await query(
    `SELECT f.mime, f.data FROM sync_files f JOIN sync_devices d ON d.id = f.device_id
     WHERE f.sha256 = $1 AND ($2::int IS NULL OR d.branch_id = $2) LIMIT 1`,
    [sha256, branchId]
  );
  return result.rows[0] || null;
}

const PULL_MAX = 500;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * The device a replacement device restores from: the branch's other device that has data, most recently seen first.
 * shortcut: one source device per branch (ids are only unique per device); pick by id when a branch has several shops' data.
 */
async function findRestoreSource(query, device) {
  const result = await query(
    `SELECT d.id FROM sync_devices d
     WHERE d.branch_id = $1 AND d.id <> $2 AND EXISTS (SELECT 1 FROM sync_records r WHERE r.device_id = d.id)
     ORDER BY d.last_seen_at DESC NULLS LAST, d.id DESC LIMIT 1`,
    [device.branch_id, device.id]
  );
  return result.rows[0]?.id ?? null;
}

/** One page of a source device's rows for a table, oldest first, after the (updated_at, uuid) cursor. */
async function pullRecords(query, sourceId, { table, after, afterUuid, limit }) {
  if (!SYNC_TABLES.includes(table)) throw badRequest(`جدول غير مسموح بمزامنته: ${table}`);
  const time = after ? Date.parse(after) : null;
  if (after && Number.isNaN(time)) throw badRequest('after غير صالح');
  if (afterUuid && !UUID.test(afterUuid)) throw badRequest('after_uuid غير صالح');
  const size = Math.min(Math.max(Number(limit) || PULL_MAX, 1), PULL_MAX);
  const result = await query(
    `SELECT uuid, updated_at, data FROM sync_records
     WHERE device_id = $1 AND table_name = $2 AND (updated_at, uuid) > ($3::timestamptz, $4::uuid)
     ORDER BY updated_at, uuid LIMIT $5`,
    [sourceId, table, time === null ? '-infinity' : new Date(time).toISOString(), afterUuid || NIL_UUID, size]
  );
  return {
    records: result.rows.map((r) => ({ table, uuid: r.uuid, updated_at: new Date(r.updated_at).toISOString(), data: r.data })),
    hasMore: result.rows.length === size,
  };
}

/** Active device for a key, or null. */
async function findDevice(query, key) {
  const result = await query(
    `UPDATE sync_devices SET last_seen_at = CURRENT_TIMESTAMP
     WHERE key_hash = $1 AND revoked_at IS NULL
     RETURNING id, branch_id, (expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP) AS expired`,
    [hashKey(key)]
  );
  return result.rows[0] || null;
}

/** Upsert the rows in one statement; an older copy never replaces a newer one. */
async function ingest(query, device, records) {
  // A deleted row removes the cloud copy (only if the delete is not older than the stored copy).
  const removed = records.filter((r) => r.deleted);
  records = records.filter((r) => !r.deleted);
  if (removed.length) {
    await query(
      `DELETE FROM sync_records s USING unnest($2::text[], $3::uuid[], $4::timestamptz[]) AS d(table_name, uuid, deleted_at)
       WHERE s.device_id = $1 AND s.table_name = d.table_name AND s.uuid = d.uuid AND s.updated_at <= d.deleted_at`,
      [device.id, removed.map((r) => r.table), removed.map((r) => r.uuid), removed.map((r) => r.updated_at)]
    );
  }
  if (!records.length) return { accepted: removed.length };
  await query(
    `INSERT INTO sync_records (device_id, branch_id, table_name, uuid, updated_at, data)
     SELECT $1, $2, t.table_name, t.uuid, t.updated_at, t.data
     FROM unnest($3::text[], $4::uuid[], $5::timestamptz[], $6::jsonb[])
       AS t(table_name, uuid, updated_at, data)
     ON CONFLICT (device_id, table_name, uuid) DO UPDATE
       SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, received_at = CURRENT_TIMESTAMP
       WHERE sync_records.updated_at <= EXCLUDED.updated_at`,
    [
      device.id,
      device.branch_id,
      records.map((r) => r.table),
      records.map((r) => r.uuid),
      records.map((r) => r.updated_at),
      records.map((r) => JSON.stringify(r.data)),
    ]
  );
  return { accepted: records.length + removed.length };
}

module.exports = {
  SYNC_TABLES,
  EXCLUDED_COLUMNS,
  MAX_RECORDS,
  SCHEMA_SQL,
  hashKey,
  newDeviceKey,
  readDeviceKey,
  validateBatch,
  validateFile,
  findRestoreSource,
  pullRecords,
  storeFile,
  readFile,
  MAX_FILE_BYTES,
  findDevice,
  ingest,
};
