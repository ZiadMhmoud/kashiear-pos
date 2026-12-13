import {
  ADMIN_ONLY_PAGES,
  canAccessPage,
  hasPermission,
  isAdminLockedPage,
  isAdminUser,
  resolveRoutePageFromLocation,
} from '../../src/utils/accessControl.js';

describe('hasPermission', () => {
  test('admin role and wildcard permission allow everything', () => {
    expect(hasPermission({ role: 'admin', permissions: [] }, 'users.delete')).toBe(true);
    expect(hasPermission({ role: 'cashier', permissions: ['*'] }, 'users.delete')).toBe(true);
  });

  test('an exact permission is allowed and a missing one is denied', () => {
    const cashier = { role: 'cashier', permissions: ['pos.sell'] };
    expect(hasPermission(cashier, 'pos.sell')).toBe(true);
    expect(hasPermission(cashier, 'pos.discount')).toBe(false);
  });

  test('any permission in an area implies viewing that area', () => {
    const user = { role: 'cashier', permissions: ['products.edit'] };
    expect(hasPermission(user, 'products.view')).toBe(true);
    expect(hasPermission(user, 'reports.view')).toBe(false);
  });

  test('a view permission in one area does not leak into an area with a longer name', () => {
    const user = { role: 'cashier', permissions: ['products_admin.edit'] };
    expect(hasPermission(user, 'products.view')).toBe(false);
  });

  test('a view permission does not grant other actions', () => {
    const user = { role: 'cashier', permissions: ['products.view'] };
    expect(hasPermission(user, 'products.edit')).toBe(false);
  });

  test('no user or no permissions denies safely', () => {
    expect(hasPermission(null, 'pos.sell')).toBe(false);
    expect(hasPermission({ role: 'cashier' }, 'pos.sell')).toBe(false);
    expect(hasPermission({ role: 'cashier', permissions: [] }, undefined)).toBe(false);
  });
});

describe('admin lock and page access', () => {
  const admin = { role: 'admin', systemRoleKey: null, permissions: [] };
  const manager = { role: 'cashier', systemRoleKey: 'manager', permissions: ['pos.view', 'reports.view', 'team.view', 'settings.view', 'roles.manage'] };
  const cashier = { role: 'cashier', systemRoleKey: 'cashier', permissions: ['pos.view', 'pos.sell'] };

  test('identifies true system admin only', () => {
    expect(isAdminUser(admin)).toBe(true);
    expect(isAdminUser(manager)).toBe(false);
    expect(isAdminUser(cashier)).toBe(false);
    expect(isAdminUser({ role: 'admin', systemRoleKey: 'manager' })).toBe(false);
    expect(isAdminUser(null)).toBe(false);
  });

  test('locks all admin pages against non-admin users even if permissions exist', () => {
    for (const page of ADMIN_ONLY_PAGES) {
      expect(isAdminLockedPage(page)).toBe(true);
      expect(canAccessPage(admin, page)).toBe(true);
      expect(canAccessPage(manager, page)).toBe(false);
      expect(canAccessPage(cashier, page)).toBe(false);
    }
  });

  test('allows regular operational pages based on permissions and sector', () => {
    expect(canAccessPage(cashier, 'pos', 'retail')).toBe(true);
    expect(canAccessPage(cashier, 'profile', 'retail')).toBe(true);
    expect(canAccessPage(cashier, 'updates', 'retail')).toBe(true);
    expect(canAccessPage(cashier, 'updates', 'law_firm')).toBe(true);
    expect(canAccessPage(cashier, 'reports', 'retail')).toBe(false);
    expect(canAccessPage(manager, 'reports', 'retail')).toBe(true);
    expect(canAccessPage(cashier, 'today', 'law_firm')).toBe(false);
    expect(canAccessPage({ role: 'cashier', permissions: ['cases.view'] }, 'today', 'law_firm')).toBe(true);
  });

  test('auto_workshop pages use dedicated workshop permissions without exposing enterprise admin settings', () => {
    const mechanic = { role: 'cashier', systemRoleKey: 'mechanic', permissions: ['workshop.view', 'workshop.manage'] };
    expect(canAccessPage(mechanic, 'vehicles', 'auto_workshop')).toBe(true);
    expect(canAccessPage(mechanic, 'work-orders', 'auto_workshop')).toBe(true);
    expect(canAccessPage(mechanic, 'service-reminders', 'auto_workshop')).toBe(false);
    expect(canAccessPage(mechanic, 'workshop-reports', 'auto_workshop')).toBe(false);
    expect(canAccessPage(mechanic, 'enterprise', 'auto_workshop')).toBe(false);

    const engineer = { role: 'cashier', systemRoleKey: 'workshop_engineer', permissions: ['workshop.view', 'workshop.manage', 'workshop.reminders', 'workshop.reports'] };
    expect(canAccessPage(engineer, 'service-reminders', 'auto_workshop')).toBe(true);
    expect(canAccessPage(engineer, 'workshop-reports', 'auto_workshop')).toBe(true);
  });

  test('resolves explicit routes from query, hash, or HTTP pathname without touching file:// paths', () => {
    expect(resolveRoutePageFromLocation({ protocol: 'http:', pathname: '/admin', search: '', hash: '' })).toBe('admin');
    expect(resolveRoutePageFromLocation({ protocol: 'http:', pathname: '/settings', search: '', hash: '' })).toBe('settings');
    expect(resolveRoutePageFromLocation({ protocol: 'http:', pathname: '/', search: '?page=roles', hash: '' })).toBe('roles');
    expect(resolveRoutePageFromLocation({ protocol: 'file:', pathname: '/D:/app/dist/index.html', search: '', hash: '#/users' })).toBe('users');
    expect(resolveRoutePageFromLocation({ protocol: 'file:', pathname: '/D:/app/dist/index.html', search: '', hash: '' })).toBeNull();
    expect(resolveRoutePageFromLocation({ protocol: 'http:', pathname: '/', search: '', hash: '' })).toBeNull();
  });
});
