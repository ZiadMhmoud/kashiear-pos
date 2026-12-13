const { db, initDatabase, migrateCRMTables } = require('../../electron/database/db');
initDatabase();

const {
  getModules,
  setModuleEnabled,
  getBusinessProfiles,
  getActiveBusinessProfile,
  setActiveBusinessProfile,
  getActiveBusinessConfiguration,
  getAttributeDefinitions,
  createAttributeDefinition,
  saveVariantAttributeValues,
  getVariantAttributeValues,
  getAutomationRules,
  createAutomationRule,
  seedEnterpriseDefaults,
  getRoles
} = require('../../electron/services/enterprise.service');

seedEnterpriseDefaults();

describe('Enterprise Framework Service Unit Tests', () => {
  test('seeds defaults after the database schema is initialized', () => {
    expect(getModules().length).toBeGreaterThan(0);
    expect(getActiveBusinessProfile()?.key).toBeDefined();
  });

  test('an install that still has a dropped sector goes back to retail on start', () => {
    const previous = db.prepare("SELECT value FROM settings WHERE key = 'business_type'").get();
    try {
      const insert = db.prepare("INSERT OR REPLACE INTO business_profiles (key, name, is_active, settings_json) VALUES (?, ?, ?, '{}')");
      insert.run('electronics', 'Electronics', 0);
      insert.run('spare_parts', 'Spare parts', 0);
      db.prepare('UPDATE business_profiles SET is_active = 0').run();
      db.prepare("UPDATE business_profiles SET is_active = 1 WHERE key = 'electronics'").run();
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('business_type', 'electronics')").run();

      seedEnterpriseDefaults();

      const keys = getBusinessProfiles().map((profile) => profile.key);
      expect(keys).not.toContain('electronics');
      expect(keys).not.toContain('spare_parts');
      expect(getActiveBusinessProfile().key).toBe('retail');
      expect(db.prepare("SELECT value FROM settings WHERE key = 'business_type'").get().value).toBe('retail');
    } finally {
      // the active profile follows this setting, so leave it as it was for the tests after this one
      if (previous) db.prepare("UPDATE settings SET value = ? WHERE key = 'business_type'").run(previous.value);
      else db.prepare("DELETE FROM settings WHERE key = 'business_type'").run();
    }
  });

  test('reenables the team module for an existing active business profile', () => {
    setActiveBusinessProfile('retail');
    setModuleEnabled('users', false);

    seedEnterpriseDefaults();

    expect(getActiveBusinessProfile()?.key).toBe('retail');
    expect(getModules().find((module) => module.key === 'users')?.is_enabled).toBe(1);
  });

  test('the restaurant gets the suppliers module: new by default, and an install on the old list on start', () => {
    const settingsOf = () => JSON.parse(getBusinessProfiles().find((p) => p.key === 'cafe_restaurant').settings_json);
    try {
      expect(settingsOf().enabled_modules).toContain('purchases');

      const old = { ...settingsOf(), enabled_modules: ['pos', 'inventory', 'reports', 'settings', 'shifts', 'users', 'enterprise'] };
      db.prepare("UPDATE business_profiles SET settings_json = ? WHERE key = 'cafe_restaurant'").run(JSON.stringify(old));
      setActiveBusinessProfile('cafe_restaurant');
      setModuleEnabled('purchases', false);

      seedEnterpriseDefaults();

      expect(settingsOf().enabled_modules).toContain('purchases');
      expect(getModules().find((module) => module.key === 'purchases').is_enabled).toBe(1);
    } finally {
      setActiveBusinessProfile('retail');
    }
  });

  test('CRM migration restores last_interaction_at on older customer schemas', () => {
    migrateCRMTables(); // مفيش ضمان إن مجموعة اختبارات تانية شغلت المايجريشن قبل كدا على نفس قاعدة البيانات
    db.exec('ALTER TABLE customers DROP COLUMN last_interaction_at');

    expect(() => migrateCRMTables()).not.toThrow();
    expect(
      db.prepare('PRAGMA table_info(customers)').all()
        .some((column) => column.name === 'last_interaction_at')
    ).toBe(true);
  });

  test('getModules and setModuleEnabled toggle system modules', () => {
    const modules = getModules();
    expect(Array.isArray(modules)).toBe(true);
    expect(modules.length).toBeGreaterThan(0);

    const updated = setModuleEnabled('commissions', false);
    expect(Array.isArray(updated)).toBe(true);
    setModuleEnabled('commissions', true);
  });

  test('getBusinessProfiles and getActiveBusinessProfile return profiles', () => {
    const profiles = getBusinessProfiles();
    expect(Array.isArray(profiles)).toBe(true);
    
    const active = getActiveBusinessProfile();
    expect(active).toBeDefined();
  });

  test('setActiveBusinessProfile switches current active profile', () => {
    const active = setActiveBusinessProfile('auto_workshop');
    expect(active.key).toBe('auto_workshop');
    expect(active.is_active).toBe(1);

    const configuration = getActiveBusinessConfiguration();
    const moduleStates = new Map(configuration.modules.map((module) => [module.key, module.is_enabled]));
    const attributeKeys = configuration.attributes.map((attribute) => attribute.attribute_key);
    expect(moduleStates.get('pos')).toBe(1);
    expect(moduleStates.get('subscriptions')).toBe(0);
    expect(moduleStates.get('customers')).toBe(1);
    expect(moduleStates.get('returns')).toBe(1);
    expect(moduleStates.get('shifts')).toBe(1);
    expect(configuration.settings.terms.order).toBe('أمر إصلاح سيارة');
    expect(attributeKeys).toContain('vehicle_plate');
    expect(attributeKeys).not.toContain('size');

    setActiveBusinessProfile('retail');
  });

  test('CRM business profile enables CRM without point-of-sale or inventory modules', () => {
    try {
      const active = setActiveBusinessProfile('crm');
      expect(active.key).toBe('crm');

      const moduleStates = new Map(
        getActiveBusinessConfiguration().modules.map((module) => [module.key, module.is_enabled])
      );
      expect(moduleStates.get('crm')).toBe(1);
      expect(moduleStates.get('reports')).toBe(1);
      expect(moduleStates.get('pos')).toBe(0);
      expect(moduleStates.get('inventory')).toBe(0);
      expect(moduleStates.get('subscriptions')).toBe(0);
    } finally {
      setActiveBusinessProfile('retail');
    }
  });

  test('business profiles enable only their configured feature modules plus shared operations', () => {
    const sharedModules = ['pos', 'settings', 'enterprise', 'returns', 'shifts', 'users'];
    const readModuleStates = () => new Map(
      getActiveBusinessConfiguration().modules.map((module) => [module.key, module.is_enabled])
    );

    try {
      setActiveBusinessProfile('retail');
      let states = readModuleStates();
      expect(states.get('subscriptions')).toBe(0);

      setActiveBusinessProfile('grocery');
      states = readModuleStates();
      expect(states.get('inventory')).toBe(1);
      expect(states.get('purchases')).toBe(1);
      expect(states.get('crm')).toBe(0);
      expect(states.get('subscriptions')).toBe(0);
      expect(states.get('commissions')).toBe(0);
      sharedModules.forEach((moduleKey) => expect(states.get(moduleKey)).toBe(1));

      setActiveBusinessProfile('subscriptions_gym');
      states = readModuleStates();
      expect(states.get('subscriptions')).toBe(1);
      expect(states.get('crm')).toBe(1);
      expect(states.get('inventory')).toBe(0);
      expect(states.has('orders')).toBe(false);
      sharedModules.forEach((moduleKey) => expect(states.get(moduleKey)).toBe(1));

      setActiveBusinessProfile('auto_workshop');
      const autoWorkshop = getActiveBusinessConfiguration();
      states = new Map(autoWorkshop.modules.map((module) => [module.key, module.is_enabled]));
      const autoAttributes = autoWorkshop.attributes.map((attribute) => attribute.attribute_key);
      expect(states.get('inventory')).toBe(1);
      expect(autoAttributes).toEqual(expect.arrayContaining([
        'car_make',
        'car_model',
        'year',
        'vehicle_plate',
        'odometer',
        'fault_description',
      ]));
    } finally {
      setActiveBusinessProfile('retail');
    }
  });

  test('getAttributeDefinitions and createAttributeDefinition handle custom attributes', () => {
    const defs = getAttributeDefinitions();
    expect(Array.isArray(defs)).toBe(true);

    const attrKey = 'test_year_' + Date.now();
    let attrId;
    try {
      attrId = createAttributeDefinition({
        attribute_name: 'سنة الصنع الاختبارية',
        attribute_key: attrKey,
        data_type: 'number'
      });
      expect(attrId).toBeDefined();

      expect(() => createAttributeDefinition({ attribute_name: '' })).toThrow('مطلوبان');
    } finally {
      if (attrId) {
        db.prepare('DELETE FROM product_attribute_definitions WHERE id = ?').run(attrId);
      }
    }
  });

  test('the cafe profile adds no preset product fields (no milk type or sugar level)', () => {
    try {
      setActiveBusinessProfile('cafe_restaurant');
      const keys = getAttributeDefinitions().map((attribute) => attribute.attribute_key);
      expect(keys).not.toEqual(expect.arrayContaining(['milk_type']));
      expect(keys).not.toContain('sweetness_level');
      expect(keys).not.toContain('car_make');
    } finally {
      setActiveBusinessProfile('retail');
    }
  });

  test('rows left by the removed electronics sector stay hidden in every sector', () => {
    const legacy = [['device_type', 'نوع الجهاز'], ['imei_serial', 'رقم IMEI / الرقم التسلسلي'], ['warranty_status', 'حالة الضمان']];
    const ids = legacy.map(([attribute_key, attribute_name]) => createAttributeDefinition({ attribute_name, attribute_key, data_type: 'text' }));
    try {
      for (const profile of ['cafe_restaurant', 'retail', 'grocery']) {
        setActiveBusinessProfile(profile);
        const keys = getAttributeDefinitions().map((attribute) => attribute.attribute_key);
        for (const [key] of legacy) expect(keys).not.toContain(key);
      }
    } finally {
      for (const id of ids) db.prepare('DELETE FROM product_attribute_definitions WHERE id = ?').run(id);
      setActiveBusinessProfile('retail');
    }
  });

  test('switching profiles preserves values for attributes hidden by the active profile', () => {
    let productId;
    let variantId;
    try {
      setActiveBusinessProfile('retail');
      const retailAttributes = getAttributeDefinitions();
      const materialId = retailAttributes.find((attribute) => attribute.attribute_key === 'material')?.id;
      expect(materialId).toBeDefined();

      productId = db.prepare('INSERT INTO products (name) VALUES (?)').run('Profile test product').lastInsertRowid;
      variantId = db.prepare(`
        INSERT INTO product_variants
          (product_id, sku, purchase_price, selling_price, stock_quantity)
        VALUES (?, ?, ?, ?, ?)
      `).run(productId, `PROFILE-TEST-${Date.now()}`, 1, 2, 1).lastInsertRowid;

      saveVariantAttributeValues(variantId, { [materialId]: 'Cotton' });
      setActiveBusinessProfile('auto_workshop');
      const workshopAttributes = getAttributeDefinitions();
      const serialId = workshopAttributes.find((attribute) => attribute.attribute_key === 'vehicle_plate')?.id;
      expect(serialId).toBeDefined();
      saveVariantAttributeValues(variantId, { [serialId]: 'SN-001' });

      const values = getVariantAttributeValues(variantId);
      expect(values.find((value) => value.attribute_id === materialId)?.value).toBe('Cotton');
      expect(values.find((value) => value.attribute_id === serialId)?.value).toBe('SN-001');
    } finally {
      if (productId) db.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run(productId);
      setActiveBusinessProfile('retail');
    }
  });

  test('getAutomationRules and createAutomationRule register rules', () => {
    const rulesBefore = getAutomationRules();
    expect(Array.isArray(rulesBefore)).toBe(true);

    let ruleId;
    try {
      ruleId = createAutomationRule({
        rule_name: 'تنبيه مخزون منخفض تلقائي',
        trigger_event: 'stock_low',
        action_type: 'notify_user',
        action_payload_json: { title: 'تنبيه مخزون' }
      });
      expect(ruleId).toBeDefined();
    } finally {
      if (ruleId) {
        db.prepare('DELETE FROM automation_rules WHERE id = ?').run(ruleId);
      }
    }
  });

  test('getRoles returns default roles including admin and cashier', () => {
    const roles = getRoles();
    expect(Array.isArray(roles)).toBe(true);
    const admin = roles.find(r => r.role_key === 'admin');
    expect(admin).toBeDefined();
  });

  test('matchesCondition correctly evaluates numeric thresholds and field comparisons', () => {
    const { matchesCondition } = require('../../electron/services/enterprise.service');
    expect(matchesCondition({ threshold: 100 }, { amount: 150 })).toBe(true);
    expect(matchesCondition({ threshold: 100 }, { amount: 50 })).toBe(false);
    expect(matchesCondition({ field: 'status', operator: '==', value: 'urgent' }, { status: 'urgent' })).toBe(true);
    expect(matchesCondition({ field: 'status', operator: '==', value: 'urgent' }, { status: 'normal' })).toBe(false);
  });

  test('evaluateEventAutomations triggers actions for matched conditions without throwing', () => {
    const { createAutomationRule, evaluateEventAutomations } = require('../../electron/services/enterprise.service');
    let ruleId;
    try {
      ruleId = createAutomationRule({
        rule_name: 'قاعدة خصم مخزون عاجلة',
        trigger_event: 'stock_low',
        condition_json: { threshold: 5 },
        action_type: 'notify_user',
        action_payload_json: { title: 'مخزون حرج جداً' }
      });

      expect(() => {
        evaluateEventAutomations('stock_low', { stock: 2, product_name: 'منتج تجريبي' });
      }).not.toThrow();
    } finally {
      if (ruleId) {
        db.prepare('DELETE FROM automation_rules WHERE id = ?').run(ruleId);
      }
    }
  });

  test('createRole and setRolePermissions handle custom role creation and granular matrix', () => {
    const { createRole, setRolePermissions, getRoles } = require('../../electron/services/enterprise.service');
    const testRoleKey = 'supervisor_test_' + Date.now();
    // setRolePermissions checks who is granting; act as the main admin.
    const requireAuthSpy = jest.spyOn(require('../../electron/services/auth.service'), 'requireAuth')
      .mockReturnValue({ id: 1 });
    const getByIdSpy = jest.spyOn(require('../../electron/repositories/users.repository'), 'getById')
      .mockReturnValue({ id: 1, role: 'admin', system_role_key: null });
    try {
      createRole(testRoleKey, 'مشرف اختبارات', 'دور مخصص للاختبارات');

      const permissions = ['pos.view', 'pos.sell', 'customers.view', 'reports.view'];
      setRolePermissions(testRoleKey, permissions);

      const roles = getRoles();
      const createdRole = roles.find(r => r.role_key === testRoleKey);
      expect(createdRole).toBeDefined();
      expect(createdRole.permissions).toEqual(expect.arrayContaining(permissions));
    } finally {
      requireAuthSpy.mockRestore();
      getByIdSpy.mockRestore();
      db.prepare('DELETE FROM system_roles WHERE role_key = ?').run(testRoleKey);
      db.prepare('DELETE FROM role_permissions WHERE role_key = ?').run(testRoleKey);
    }
  });

  test('server permission catalog matches active sector and rejects cross-sector role permissions', () => {
    const { getPermissionCatalog, setRolePermissions } = require('../../electron/services/enterprise.service');
    const requireAuthSpy = jest.spyOn(require('../../electron/services/auth.service'), 'requireAuth')
      .mockReturnValue({ id: 1 });
    const getByIdSpy = jest.spyOn(require('../../electron/repositories/users.repository'), 'getById')
      .mockReturnValue({ id: 1, role: 'admin', system_role_key: null });

    try {
      setActiveBusinessProfile('grocery');
      const groceryCatalog = getPermissionCatalog();
      expect(groceryCatalog.sectorKey).toBe('grocery');
      expect(groceryCatalog.allPermissions).toContain('pos.refund');
      expect(groceryCatalog.allPermissions).not.toContain('subscriptions.freeze');
      expect(groceryCatalog.dangerWarnings['inventory.adjust']).toContain('خطيرة');
      expect(() => setRolePermissions('cashier', ['subscriptions.freeze']))
        .toThrow('تحتوي قائمة الصلاحيات على صلاحية غير متوافقة مع القطاع الحالي');

      setActiveBusinessProfile('subscriptions_gym');
      const gymCatalog = getPermissionCatalog();
      expect(gymCatalog.sectorKey).toBe('subscriptions_gym');
      expect(gymCatalog.allPermissions).toContain('subscriptions.freeze');
      expect(gymCatalog.allPermissions).not.toContain('pos.refund');
      expect(gymCatalog.allPermissions).not.toContain('suppliers.manage');
      expect(() => setRolePermissions('cashier', ['pos.refund']))
        .toThrow('تحتوي قائمة الصلاحيات على صلاحية غير متوافقة مع القطاع الحالي');
    } finally {
      setActiveBusinessProfile('retail');
      requireAuthSpy.mockRestore();
      getByIdSpy.mockRestore();
    }
  });
});
