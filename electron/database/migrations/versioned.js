const fs = require('node:fs');
const path = require('node:path');

// Everything up to this version is the old hard-coded chain in migrations/index.js. It never changes.
// Every later schema change is one file in versions/, named NNNN_what_it_does.js.
const BASELINE_VERSION = 49;
const VERSIONS_DIR = path.join(__dirname, 'versions');
const FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.js$/;

// Reads names only (no require), so connection.js can compute the target version cheaply.
function listMigrationFiles(dir = VERSIONS_DIR) {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((name) => FILE_PATTERN.test(name)).sort();
  const seen = new Set();
  return files.map((file) => {
    const version = Number(file.slice(0, 4));
    if (version <= BASELINE_VERSION) throw new Error(`[migrations] ${file}: رقم الترحيل يجب أن يكون أكبر من ${BASELINE_VERSION}`);
    if (seen.has(version)) throw new Error(`[migrations] رقم الترحيل ${version} مكرر`);
    seen.add(version);
    return { version, file, name: file.slice(5, -3) };
  });
}

function latestSchemaVersion(dir = VERSIONS_DIR) {
  const list = listMigrationFiles(dir);
  return list.length ? list[list.length - 1].version : BASELINE_VERSION;
}

// Applies every migration file that is not yet recorded. Each one runs in its own transaction together with
// its bookkeeping row and the user_version bump, so a failure leaves the database exactly as it was.
function runVersionedMigrations(db, dir = VERSIONS_DIR) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const userVersion = db.pragma('user_version', { simple: true }) || 0;
  if (userVersion >= BASELINE_VERSION) {
    db.prepare("INSERT OR IGNORE INTO schema_migrations (version, name) VALUES (?, 'baseline')").run(BASELINE_VERSION);
  }

  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version));
  const insert = db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)');
  const done = [];

  for (const { version, file, name } of listMigrationFiles(dir)) {
    if (applied.has(version)) continue;
    // shortcut: files are trusted app code; no checksum of already-applied files, add one if files ever get edited after release.
    const migration = require(path.join(dir, file));
    if (typeof migration.up !== 'function') throw new Error(`[migrations] ${file}: يجب أن يصدّر الملف دالة up(db)`);
    try {
      db.transaction(() => {
        migration.up(db);
        insert.run(version, name);
        db.pragma(`user_version = ${version}`);
      })();
    } catch (err) {
      err.message = `[ترحيل ${file}] ${err.message}`;
      err.migrationVersion = version;
      throw err;
    }
    done.push(version);
  }
  // The legacy chain can leave user_version below what schema_migrations says is applied (e.g. a re-run); realign it.
  const highest = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v || 0;
  if ((db.pragma('user_version', { simple: true }) || 0) < highest) db.pragma(`user_version = ${highest}`);
  return done;
}

module.exports = { BASELINE_VERSION, VERSIONS_DIR, listMigrationFiles, latestSchemaVersion, runVersionedMigrations };
