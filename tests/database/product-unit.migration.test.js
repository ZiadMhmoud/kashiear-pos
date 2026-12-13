// Restaurant ingredients carry a unit (kg, liter...), so products needs a unit column.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

describe('products.unit column', () => {
  beforeAll(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); runAllMigrations(); });
  afterAll(() => { console.log.mockRestore(); closeDatabase(); });

  it('exists after migrations', () => {
    expect(db.prepare('PRAGMA table_info(products)').all().map((c) => c.name)).toContain('unit');
  });
});
