// An install already at the current schema version must still get delivery_orders.delivery_fee / payment_method,
// otherwise every order arriving from the Worker inbox is rejected ("no column named delivery_fee").
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const columns = () => db.prepare('PRAGMA table_info(delivery_orders)').all().map((c) => c.name);

describe('delivery_orders columns on an up-to-date database', () => {
  beforeAll(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); runAllMigrations(); });
  afterAll(() => { console.log.mockRestore(); closeDatabase(); });

  it('adds the late columns even when user_version is already current', () => {
    db.exec('ALTER TABLE delivery_orders DROP COLUMN delivery_fee; ALTER TABLE delivery_orders DROP COLUMN payment_method;');
    expect(columns()).not.toContain('delivery_fee');
    runAllMigrations(); // user_version is current: takes the early-return path
    expect(columns()).toEqual(expect.arrayContaining(['delivery_fee', 'payment_method']));
  });
});
