const {
  getPermissionForChannel,
  getPermissionForApi,
  isWorkshopChannel,
  VALID_PERMISSIONS,
} = require('../../electron/security/permissions');
const { evaluateAccessControl, MAC_LEVELS } = require('../../shared/accessControlEngine');

describe('permission routing', () => {
  test('maps team actions and employee-specific imports to the required permissions', () => {
    expect(getPermissionForChannel('users:getAll')).toBe('team.view');
    expect(getPermissionForChannel('users:add')).toBe('team.manage');
    expect(getPermissionForChannel('import:excel', [{ type: 'employees' }])).toBe('team.import');
    expect(getPermissionForChannel('import:excel', [{ type: 'products' }])).toBe('products.create');
    expect(getPermissionForChannel('export:employees')).toBe('team.export');
  });

  test('maps role and sensitive operations to explicit permissions', () => {
    expect(getPermissionForChannel('enterprise:setRolePermissions')).toBe('roles.manage');
    expect(getPermissionForChannel('products:delete')).toBe('products.delete');
    expect(getPermissionForChannel('returns:process')).toBe('pos.refund');
    expect(VALID_PERMISSIONS.has('roles.manage')).toBe(true);
  });

  test('maps API requests and rejects unknown routes by default', () => {
    expect(getPermissionForApi('/api/products/add', 'POST')).toBe('products.create');
    expect(getPermissionForApi('/api/inventory/stock', 'GET')).toBe('inventory.view');
    expect(getPermissionForApi('/api/inventory/transfers', 'POST')).toBe('inventory.transfer');
    expect(getPermissionForApi('/api/inventory/adjust', 'POST')).toBe('inventory.adjust');
    expect(getPermissionForApi('/api/inventory/count', 'POST')).toBe('inventory.adjust');
    expect(getPermissionForApi('/api/inventory/reorder-level', 'POST')).toBe('inventory.manage');
    expect(getPermissionForApi('/api/inventory/branches/3', 'PUT')).toBe('inventory.manage');
    expect(getPermissionForApi('/api/users', 'GET')).toBe('team.view');
    expect(getPermissionForApi('/api/auth/session', 'GET')).toBeNull();
    expect(getPermissionForApi('/api/unknown/private', 'GET')).toBe('settings.manage');
  });

  test('maps auto-workshop and waste channels to dedicated operational permissions', () => {
    expect(getPermissionForChannel('enterprise:getWorkOrders')).toBe('workshop.view');
    expect(getPermissionForChannel('enterprise:openWorkOrder')).toBe('workshop.manage');
    expect(getPermissionForChannel('enterprise:sendMaintenanceReminder')).toBe('workshop.reminders');
    expect(getPermissionForChannel('enterprise:getWorkshopReport')).toBe('workshop.reports');
    expect(getPermissionForChannel('enterprise:orderMissingParts')).toBe('workshop.costs');
    expect(getPermissionForChannel('enterprise:collectWorkOrder')).toBe('pos.sell');
    expect(getPermissionForChannel('enterprise:setTrackingEndpoints')).toBe('settings.manage');
    expect(isWorkshopChannel('enterprise:getWorkOrders')).toBe(true);
    expect(isWorkshopChannel('enterprise:getModules')).toBe(false);
    expect(isWorkshopChannel('enterprise:setTrackingEndpoints')).toBe(false);
    expect(getPermissionForChannel('waste:getReasons')).toBe('inventory.view');
    expect(getPermissionForChannel('waste:record')).toBe('inventory.adjust');
  });

  test('unified access control allows granted custom workshop roles on autoWorkshop while locking admin_settings', () => {
    const mechanic = {
      id: 7,
      role: 'mechanic',
      systemRoleKey: 'mechanic',
      permissions: ['workshop.view', 'workshop.manage'],
    };
    expect(evaluateAccessControl({
      subject: mechanic,
      resource: {
        type: 'autoWorkshop',
        channel: 'enterprise:getWorkOrders',
        requiredPermission: 'workshop.view',
        classification: MAC_LEVELS.CONFIDENTIAL,
      },
      action: 'getWorkOrders',
    }).allowed).toBe(true);

    expect(evaluateAccessControl({
      subject: mechanic,
      resource: {
        type: 'admin_settings',
        channel: 'enterprise:setModuleEnabled',
        requiredPermission: 'enterprise.manage',
        classification: MAC_LEVELS.RESTRICTED,
      },
      action: 'setModuleEnabled',
    }).allowed).toBe(false);
  });
});
