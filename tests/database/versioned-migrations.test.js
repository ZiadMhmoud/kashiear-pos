const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { listMigrationFiles, latestSchemaVersion, runVersionedMigrations, BASELINE_VERSION } = require('../../electron/database/migrations/versioned');
const { isOlder, checkAppVersion } = require('../../electron/security/appVersionGate');

let dir;
let db;
const write = (file, body) => fs.writeFileSync(path.join(dir, file), body);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-mig-'));
  db = new Database(':memory:');
  db.pragma(`user_version = ${BASELINE_VERSION}`);
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('versioned migrations', () => {
  test('no files means the baseline version', () => {
    expect(latestSchemaVersion(dir)).toBe(BASELINE_VERSION);
    expect(runVersionedMigrations(db, dir)).toEqual([]);
    expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: BASELINE_VERSION }]);
  });

  test('applies new files in order, once, and records them', () => {
    write('0051_b.js', "module.exports = { up(db) { db.exec('ALTER TABLE t ADD COLUMN b TEXT'); } };");
    write('0050_a.js', "module.exports = { up(db) { db.exec('CREATE TABLE t (id INTEGER)'); } };");
    expect(latestSchemaVersion(dir)).toBe(51);
    expect(runVersionedMigrations(db, dir)).toEqual([50, 51]);
    expect(runVersionedMigrations(db, dir)).toEqual([]);
    expect(db.pragma('user_version', { simple: true })).toBe(51);
  });

  test('a failing migration rolls back everything it did and stops the chain', () => {
    write('0050_ok.js', "module.exports = { up(db) { db.exec('CREATE TABLE t (id INTEGER)'); } };");
    write('0051_bad.js', "module.exports = { up(db) { db.exec('CREATE TABLE half (id INTEGER)'); throw new Error('boom'); } };");
    write('0052_never.js', "module.exports = { up(db) { db.exec('CREATE TABLE never (id INTEGER)'); } };");
    expect(() => runVersionedMigrations(db, dir)).toThrow(/0051_bad\.js.*boom/);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    expect(tables).toContain('t');
    expect(tables).not.toContain('half');
    expect(tables).not.toContain('never');
    expect(db.pragma('user_version', { simple: true })).toBe(50);
  });

  test('rejects numbers at or below the baseline and duplicates', () => {
    write('0049_old.js', 'module.exports = { up() {} };');
    expect(() => listMigrationFiles(dir)).toThrow(/أكبر من/);
    fs.rmSync(path.join(dir, '0049_old.js'));
    write('0050_a.js', 'module.exports = { up() {} };');
    write('0050_b.js', 'module.exports = { up() {} };');
    expect(() => listMigrationFiles(dir)).toThrow(/مكرر/);
  });
});

describe('app version gate', () => {
  test('compares versions', () => {
    expect(isOlder('1.0.2', '1.0.3')).toBe(true);
    expect(isOlder('1.0.3', '1.0.3')).toBe(false);
    expect(isOlder('1.10.0', '1.9.9')).toBe(false);
  });
  test('blocks only a known-old app', () => {
    const req = (v) => ({ headers: v ? { 'x-app-version': v } : {} });
    expect(checkAppVersion(req('1.0.1'), '1.0.3').code).toBe('APP_UPDATE_REQUIRED');
    expect(checkAppVersion(req('1.0.3'), '1.0.3')).toBeNull();
    expect(checkAppVersion(req(null), '1.0.3')).toBeNull();
    expect(checkAppVersion(req('1.0.1'), '')).toBeNull();
  });
});
