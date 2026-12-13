// v48 splits a restaurant's dishes (kind='menu') from its ingredients (kind='stock').
// An existing restaurant is backfilled; every other sector is left alone.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

function product(name) {
  const productId = db.prepare('INSERT INTO products (name) VALUES (?)').run(name).lastInsertRowid;
  const variantId = db.prepare('INSERT INTO product_variants (product_id, sku, purchase_price, selling_price, stock_quantity) VALUES (?, ?, 1, 2, 0)')
    .run(productId, `SKU-${name}`).lastInsertRowid;
  return { productId, variantId };
}
const kindOf = (id) => db.prepare('SELECT kind FROM products WHERE id = ?').get(id).kind;

function rollBackTo47(profileKey) {
  db.exec('DROP TABLE IF EXISTS recipe_items; DELETE FROM product_variants; DELETE FROM products;');
  db.exec('ALTER TABLE products DROP COLUMN kind');
  db.prepare('UPDATE business_profiles SET is_active = 0').run();
  db.prepare("INSERT OR REPLACE INTO business_profiles (key, name, is_active, settings_json) VALUES (?, ?, 1, '{}')").run(profileKey, profileKey);
  db.pragma('user_version = 47');
}

describe('v48 products.kind migration', () => {
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    runAllMigrations();
  });
  afterAll(() => {
    console.log.mockRestore();
    closeDatabase();
  });

  it('new products are stock items by default', () => {
    const { productId } = product('عادي');
    expect(kindOf(productId)).toBe('stock');
  });

  it('a restaurant keeps ingredients as stock and moves everything else to the menu', () => {
    rollBackTo47('cafe_restaurant');
    require('../../electron/database/migrations/recipes').ensureRecipes(db);
    const meat = product('لحمة');
    const burger = product('برجر');
    const water = product('مياه');
    db.prepare('INSERT INTO recipe_items (variant_id, ingredient_variant_id, quantity) VALUES (?, ?, 1)').run(burger.variantId, meat.variantId);

    runAllMigrations();

    expect(kindOf(meat.productId)).toBe('stock');
    expect(kindOf(burger.productId)).toBe('menu');
    expect(kindOf(water.productId)).toBe('menu');
    expect(db.pragma('user_version', { simple: true })).toBe(require('../../electron/database/connection').DATABASE_SCHEMA_VERSION);
  });

  it('any other sector is not touched', () => {
    rollBackTo47('retail');
    const shirt = product('تيشيرت');

    runAllMigrations();

    expect(kindOf(shirt.productId)).toBe('stock');
  });
});
