// Photos and signatures live as files next to the database, not as base64 inside it (which makes shop.db balloon).
// The database keeps a short "file:<name>" reference. Values that are still base64 (rows saved before this) pass through untouched.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { dbPath } = require('../database/connection');

const EXT = { png: 'png', jpeg: 'jpg', webp: 'webp' };
const DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;
const NAME = /^[0-9a-f-]{36}\.(png|jpg|webp)$/;
const dir = () => path.join(path.dirname(dbPath), 'media');

function save(value) {
  const m = typeof value === 'string' && DATA_URL.exec(value);
  if (!m) return value;
  const name = `${crypto.randomUUID()}.${EXT[m[1]]}`;
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(dir(), 0o700);
  if (process.env.NODE_ENV !== 'test') {
    if (!require('../security/dataLock').lockPathToOwner(dir(), true)) {
      throw new Error('تعذر تأمين مجلد الصور والتوقيعات بصلاحيات المستخدم الحالي');
    }
  }
  fs.writeFileSync(path.join(dir(), name), Buffer.from(m[2], 'base64'), { mode: 0o600 });
  return `file:${name}`;
}

function load(value) {
  if (typeof value !== 'string' || !value.startsWith('file:')) return value;
  const name = value.slice(5);
  if (!NAME.test(name)) return null;
  const ext = name.split('.').pop();
  try {
    return `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${fs.readFileSync(path.join(dir(), name)).toString('base64')}`;
  } catch {
    return null; // file removed by hand: show no picture rather than crash the screen
  }
}

function remove(value) {
  if (typeof value !== 'string' || !value.startsWith('file:') || !NAME.test(value.slice(5))) return;
  try { fs.unlinkSync(path.join(dir(), value.slice(5))); } catch {}
}

// Rows written before photos moved to files still hold base64 inside shop.db. Run once at startup: moves them out,
// writes the file first and updates the row after, so a failure leaves a harmless orphan file, never a lost picture.
function migrateLegacy(database) {
  let moved = 0;
  const intakes = database.prepare("SELECT work_order_id, photos, signature FROM work_order_intakes WHERE photos LIKE '%data:image/%' OR signature LIKE 'data:image/%'").all();
  for (const row of intakes) {
    try {
      const photos = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(row.photos)).map(([k, v]) => [k, save(v)])));
      database.prepare('UPDATE work_order_intakes SET photos = ?, signature = ? WHERE work_order_id = ?').run(photos, save(row.signature), row.work_order_id);
      moved += 1;
    } catch { /* leave this row as it is */ }
  }
  for (const row of database.prepare("SELECT id, data FROM work_order_photos WHERE data LIKE 'data:image/%'").all()) {
    database.prepare('UPDATE work_order_photos SET data = ? WHERE id = ?').run(save(row.data), row.id);
    moved += 1;
  }
  return moved;
}

module.exports = { save, load, remove, migrateLegacy };
