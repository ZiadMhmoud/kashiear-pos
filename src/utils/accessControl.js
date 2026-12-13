export const ADMIN_ONLY_PAGES = new Set([
  'admin',
  'settings',
  'roles',
  'users',
  'salaries',
  'enterprise',
  'webhooks',
  'screen-designer',
]);

export const PAGE_PERMISSIONS = {
  today: 'pos.view',
  pos: 'pos.view',
  kitchen: 'pos.view',
  reservations: 'pos.view',
  'delivery-inbox': 'pos.view',
  'food-cost': 'reports.view',
  waste: 'inventory.adjust',
  batches: 'products.view',
  salon: 'pos.view',
  cases: 'cases.view',
  courts: 'cases.view',
  appointments: 'appointments.view',
  subscriptions: 'subscriptions.view',
  vehicles: 'workshop.view',
  'work-orders': 'workshop.view',
  'service-reminders': 'workshop.reminders',
  'workshop-reports': 'workshop.reports',
  trainers: 'subscriptions.view',
  'gym-gate': 'subscriptions.view',
  'gym-checkout': 'subscriptions.view',
  'gym-attendance': 'subscriptions.view',
  commissions: 'commissions.view',
  returns: 'pos.refund',
  products: 'products.view',
  menu: 'products.view',
  branches: 'inventory.view',
  customers: 'customers.view',
  crm: 'customers.view',
  suppliers: 'suppliers.view',
  shifts: 'shifts.view',
  reports: 'reports.view',
  recommendations: 'reports.view',
  users: 'team.view',
  attendance: 'attendance.view',
  leaves: 'leaves.view',
  roles: 'roles.manage',
  salaries: 'team.view',
  settings: 'settings.view',
  profile: null,
  enterprise: 'enterprise.view',
  webhooks: 'settings.manage',
};

export function isAdminUser(user) {
  return Boolean(user && user.role === 'admin' && !user.systemRoleKey);
}

export function isAdminLockedPage(page) {
  return ADMIN_ONLY_PAGES.has(page);
}

export function getPagePermission(page, profileKey = 'retail') {
  if (profileKey === 'law_firm' && page === 'today') return 'cases.view';
  return PAGE_PERMISSIONS[page];
}

export function canAccessPage(user, page, profileKey = 'retail') {
  if (!user || !page) return false;
  if (page === 'profile' || page === 'updates') return true;
  if (isAdminUser(user)) return true;
  if (isAdminLockedPage(page)) return false;
  const permission = getPagePermission(page, profileKey);
  return permission ? hasPermission(user, permission) : false;
}

/**
 * Resolve an explicit page key from browser URL (?page=..., #/..., or /<route>)
 * while ignoring Electron's packaged file://.../index.html path.
 */
export function resolveRoutePageFromLocation(loc) {
  if (!loc) return null;
  try {
    if (loc.search) {
      const params = new URLSearchParams(loc.search);
      const queryPage = params.get('page')?.trim().toLowerCase();
      if (queryPage) return queryPage;
    }

    const hash = String(loc.hash || '').replace(/^#\/?/, '').trim();
    if (hash) {
      const segment = hash.split(/[/?#]/)[0]?.toLowerCase();
      if (segment) return segment;
    }

    if (loc.protocol !== 'file:' && loc.pathname) {
      const cleanPath = String(loc.pathname).replace(/^\/+|\/+$/g, '');
      if (cleanPath && cleanPath !== 'index.html' && !cleanPath.endsWith('.html')) {
        const segment = cleanPath.split('/')[0]?.toLowerCase();
        if (segment) return segment;
      }
    }
  } catch {
    // Ignore malformed location values
  }
  return null;
}

export function hasPermission(user, permission) {
  if (user?.role === 'admin' || user?.permissions?.includes('*')) return true;
  const permissions = user?.permissions || [];
  if (permissions.includes(permission)) return true;
  if (!permission?.endsWith('.view')) return false;
  const permissionPrefix = `${permission.slice(0, -'.view'.length)}.`;
  return permissions.some((granted) => granted.startsWith(permissionPrefix));
}

/**
 * Access Control Intrusion & Tamper Detection Guard
 * يتحقق من الصلاحية، وفي حال محاولة مستخدم بدون صلاحية الوصول يتم إطلاق إجراء الحظر الأمني والتراجع فوراً
 */
export function assertPermissionOrBreach(user, permission, onBreach, context = {}) {
  const allowed = hasPermission(user, permission);
  if (!allowed && typeof onBreach === 'function') {
    onBreach({
      reason: 'permission_tamper_attempt',
      permission,
      user: user?.username,
      role: user?.role,
      ...context,
    });
  }
  return allowed;
}
