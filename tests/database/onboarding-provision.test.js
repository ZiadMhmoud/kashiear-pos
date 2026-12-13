// Provisioning writes each sector's own data: gym packages land in the real
// packages table with the prices the owner edited, services carry no stock.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
const onboardingRepo = require('../../electron/repositories/onboarding.repository');
const { validateProvisionPayload } = require('../../electron/validators/onboarding.validator');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

describe('onboarding provisioning', () => {
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    runAllMigrations();
  });

  afterAll(() => {
    console.log.mockRestore();
    closeDatabase();
  });

  describe('missing sector templates (restored or copied database)', () => {
    const { SECTOR_PRESETS } = require('../../electron/database/onboardingPresets.data');
    const onboardingService = require('../../electron/services/onboarding.service');
    const count = () => db.prepare('SELECT COUNT(*) AS c FROM onboarding_presets').get().c;

    it('re-seeds them at startup even though the schema version is already current', () => {
      db.prepare('DELETE FROM onboarding_presets').run();
      expect(count()).toBe(0);
      runAllMigrations(); // user_version is already current here: the old code skipped seeding
      expect(count()).toBe(SECTOR_PRESETS.length);
      expect(onboardingRepo.getPresetByKey('cafe_restaurant')).toBeTruthy();
    });

    it('does not touch templates that are all there', () => {
      db.prepare("UPDATE onboarding_presets SET sector_tagline = 'edited' WHERE sector_key = 'retail'").run();
      runAllMigrations();
      expect(onboardingRepo.getPresetByKey('retail').sector_tagline).toBe('edited');
    });

    it('the wizard heals itself when a template is requested while they are missing', () => {
      db.prepare('DELETE FROM onboarding_presets').run();
      expect(onboardingService.getPresetByKey('law_firm').sector_key).toBe('law_firm');
      db.prepare('DELETE FROM onboarding_presets').run();
      expect(onboardingService.getPresets()).toHaveLength(SECTOR_PRESETS.length);
    });

    it('still says "not available" for a sector that does not exist', () => {
      expect(() => onboardingService.getPresetByKey('no_such_sector')).toThrow('غير متوفر');
    });
  });

  it('ships no sample products or add-ons: the owner types everything', () => {
    for (const preset of onboardingRepo.getPresets()) {
      expect(preset.starter_products).toEqual([]);
      expect(preset.starter_addons).toEqual([]);
    }
  });

  describe('database setup status verification (power-cut recovery)', () => {
    it('requires admin, chosen sector, and added data before setupRequired becomes false', () => {
      expect(onboardingRepo.getDatabaseSetupStatus()).toMatchObject({
        setupRequired: true,
        hasAdmin: false,
        hasSector: false,
        hasData: false,
      });

      // Power cut right after creating admin: admin exists, no sector and no data yet
      db.prepare("INSERT INTO users (username, password_hash, role, is_active) VALUES ('owner', 'hash', 'admin', 1)").run();
      expect(onboardingRepo.getDatabaseSetupStatus()).toMatchObject({
        setupRequired: true,
        hasAdmin: true,
        hasSector: false,
        hasData: false,
      });

      // Sector chosen in settings, but no provisioned data yet
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('business_type', 'retail')").run();
      expect(onboardingRepo.getDatabaseSetupStatus()).toMatchObject({
        setupRequired: true,
        hasAdmin: true,
        hasSector: true,
        hasData: false,
      });

      // Full provisioning completes: admin + sector + data all present
      const preset = onboardingRepo.getPresetByKey('retail');
      const payload = validateProvisionPayload({
        sectorKey: 'retail',
        storeName: 'متجر النور',
        categories: preset.starter_categories,
        products: [{ name: 'منتج تجريبي', category_name: preset.starter_categories[0].name, selling_price: 25 }],
      });
      onboardingRepo.provisionSectorData(payload);

      expect(onboardingRepo.getDatabaseSetupStatus()).toMatchObject({
        setupRequired: false,
        hasAdmin: true,
        hasSector: true,
        hasData: true,
      });
    });
  });

  it('creates gym packages from the plan items the owner entered, and stock only for goods', () => {
    const preset = onboardingRepo.getPresetByKey('subscriptions_gym');
    const category = preset.starter_categories[0].name;
    const products = [
      { name: 'عضوية شهرية', category_name: category, selling_price: 500, is_service: true, package: { type: 'time_based', duration_days: 30 } },
      { name: 'باقة 12 حصة', category_name: category, selling_price: 900, is_service: true, package: { type: 'session_based', duration_days: 60, total_credits: 12 } },
      { name: 'بروتين', category_name: category, selling_price: 100, purchase_price: 70, stock_quantity: 40 },
      // a hand-added item without terms stays a plain service, not a package
      { name: 'جلسة InBody', category_name: category, selling_price: 100, is_service: true },
    ];

    const payload = validateProvisionPayload({ sectorKey: 'subscriptions_gym', storeName: 'جيم', categories: preset.starter_categories, products });
    const summary = onboardingRepo.provisionSectorData(payload);

    const packages = db.prepare('SELECT name, type, price, duration_days, total_credits FROM packages ORDER BY id').all();
    expect(summary.packages_count).toBe(2);
    expect(packages.find((p) => p.name.includes('شهرية'))).toMatchObject({ price: 500, duration_days: 30, type: 'time_based' });
    expect(packages.find((p) => p.name.includes('12'))).toMatchObject({ total_credits: 12, type: 'session_based' });

    const rows = db.prepare(`
      SELECT p.name, p.is_service, v.stock_quantity, v.barcode
      FROM products p JOIN product_variants v ON v.product_id = p.id
    `).all();
    for (const row of rows.filter((r) => r.is_service)) {
      expect(row).toMatchObject({ stock_quantity: 0, barcode: null });
    }
    expect(rows.find((r) => r.name.includes('بروتين'))).toMatchObject({ is_service: 0, stock_quantity: 40 });
  });
});
