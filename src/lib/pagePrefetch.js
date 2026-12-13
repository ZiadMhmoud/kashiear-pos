// Predictive page preloading: learns which page follows which (per device) and warms the chunks of
// the likely next pages while the app is idle, plus on sidebar hover. Import specifiers resolve to the
// same modules as the lazy() calls in App.jsx, so the bundler/browser serve them from one cache.
const loaders = {
  today: () => import('../pages/TodayPage.jsx'),
  products: () => import('../pages/ProductsPage.jsx'),
  branches: () => import('../pages/InventoryManagementPage.jsx'),
  appointments: () => import('../pages/AppointmentsPage.jsx'),
  crm: () => import('../pages/CRMPage.jsx'),
  reports: () => import('../pages/ReportsPage.jsx'),
  recommendations: () => import('../pages/RecommendationsPage.jsx'),
  customers: () => import('../pages/CustomersEntry.jsx'),
  suppliers: () => import('../pages/SuppliersPage.jsx'),
  shifts: () => import('../pages/ShiftsPage.jsx'),
  users: () => import('../pages/UsersPage.jsx'),
  attendance: () => import('../pages/AttendancePage.jsx'),
  leaves: () => import('../pages/LeavesPage.jsx'),
  settings: () => import('../pages/SettingsPage.jsx'),
  profile: () => import('../pages/ProfilePage.jsx'),
  kitchen: () => import('../pages/KitchenDisplayPage.jsx'),
  reservations: () => import('../pages/ReservationsPage.jsx'),
  'delivery-inbox': () => import('../pages/DeliveryInboxPage.jsx'),
  'food-cost': () => import('../pages/FoodCostPage.jsx'),
  menu: () => import('../pages/MenuPage.jsx'),
  waste: () => import('../pages/WastePage.jsx'),
  batches: () => import('../pages/BatchesPage.jsx'),
  subscriptions: () => import('../pages/SubscriptionsPage.jsx'),
  vehicles: () => import('../pages/VehiclesPage.jsx'),
  'work-orders': () => import('../pages/WorkOrdersPage.jsx'),
  'service-reminders': () => import('../pages/MaintenanceRemindersPage.jsx'),
  'workshop-reports': () => import('../pages/WorkshopReportsPage.jsx'),
  trainers: () => import('../pages/GymTrainingPage.jsx'),
  'gym-gate': () => import('../pages/GymGatePage.jsx'),
  'gym-checkout': () => import('../pages/GymCheckoutPage.jsx'),
  'gym-attendance': () => import('../pages/GymAttendancePage.jsx'),
  commissions: () => import('../pages/CommissionsPage.jsx'),
  enterprise: () => import('../pages/EnterpriseManagementPage.jsx'),
  roles: () => import('../pages/RolesPage.jsx'),
  salaries: () => import('../pages/SalariesPage.jsx'),
  webhooks: () => import('../pages/WebhooksPage.jsx'),
  cases: () => import('../pages/CasesPage.jsx'),
  courts: () => import('../pages/CourtsPage.jsx'),
  salon: () => import('../pages/SalonPage.jsx'),
};

const STORE_KEY = 'fox.pageTransitions.v1';
const TOP_N = 3;
const done = new Set();

function readStats() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; }
}

export function prefetchPage(page) {
  const load = loaders[page];
  if (!load || done.has(page)) return;
  done.add(page);
  load().catch(() => done.delete(page)); // allow a retry if the chunk failed to load
}

export function recordTransition(from, to) {
  if (!from || !to || from === to) return;
  const stats = readStats();
  const row = stats[from] || (stats[from] = {});
  row[to] = (row[to] || 0) + 1;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(stats)); } catch { /* storage full/blocked: just stop learning */ }
}

// Warms the most likely next pages after `page`; idle-scheduled so it never competes with rendering.
export function prefetchLikelyNext(page) {
  const row = readStats()[page] || {};
  const likely = Object.entries(row).sort((a, b) => b[1] - a[1]).slice(0, TOP_N).map(([key]) => key);
  const run = () => likely.forEach(prefetchPage);
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 2000 });
  else window.setTimeout(run, 300);
}
