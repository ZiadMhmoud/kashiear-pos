const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function invokeRemoteOrLocal(method, route, localChannel, body, ...localArgs) {
  if (await ipcRenderer.invoke('central:isConfigured')) {
    return ipcRenderer.invoke('central:request', { method, route, body });
  }
  return ipcRenderer.invoke(localChannel, ...localArgs);
}

// Tables, reservations and workshop orders live on the host: a terminal asks the host
// to run the same handler, so every device sees the same data.
const HOST_ONLY_LOCAL = /^enterprise:(print|export|getModules$|getActiveProfile$|getActiveConfiguration$)/;
function invokeShared(channel, ...args) {
  if (HOST_ONLY_LOCAL.test(channel)) return ipcRenderer.invoke(channel, ...args);
  const route = '/api/ipc/' + channel.replace(':', '/');
  return invokeRemoteOrLocal('POST', route, channel, { args }, ...args);
}

async function invokeAuth(localChannel, credentials) {
  if (await ipcRenderer.invoke('central:isConfigured')) {
    if (localChannel === 'auth:login') return ipcRenderer.invoke('central:login', credentials);
    if (localChannel === 'auth:getSession') return ipcRenderer.invoke('central:getSession');
    if (localChannel === 'auth:logout') return ipcRenderer.invoke('central:logout');
    if (localChannel === 'auth:isSetupRequired') return false;
    if (localChannel === 'auth:getSetupStatus') {
      return { setupRequired: false, hasAdmin: true, hasSector: true, hasData: true, onboardingCompleted: true };
    }
    if (localChannel === 'auth:refreshSession') return ipcRenderer.invoke('central:refreshSession');
    if (localChannel === 'auth:updateProfile') return ipcRenderer.invoke('central:updateProfile', credentials);
    if (localChannel === 'auth:getMyProfile') return ipcRenderer.invoke('central:getMyProfile');
    if (localChannel === 'auth:saveMyProfile') return ipcRenderer.invoke('central:saveMyProfile', credentials);
    if (localChannel === 'auth:changePassword') return ipcRenderer.invoke('central:changePassword', credentials);
    throw new Error('هذه العملية غير متاحة لحسابات الفروع المتصلة بالخادم المركزي');
  }
  return ipcRenderer.invoke(localChannel, credentials);
}

// Keep this object as the single, documented renderer-to-main API.
contextBridge.exposeInMainWorld('electronAPI', {
  restartApp: () => ipcRenderer.invoke('app:restart'),
  getAppUpdateStatus: () => ipcRenderer.invoke('app:getUpdateStatus'),
  checkForAppUpdate: () => ipcRenderer.invoke('app:checkForUpdate'),
  installAppUpdate: () => ipcRenderer.invoke('app:installUpdate'),
  getAppReleaseHistory: (refresh) => ipcRenderer.invoke('app:getReleaseHistory', refresh),
  onAppUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('app:update-status', listener);
    return () => ipcRenderer.removeListener('app:update-status', listener);
  },
  relaunchAfterError: () => ipcRenderer.invoke('recovery:relaunch'), // error screen; works when overloaded or logged out

  // Products and variants
  addProductWithVariant: (data) =>
    invokeRemoteOrLocal('POST', '/api/products/add', 'products:addWithVariant', data, data),
  addVariantsBulk: (productId, data) => ipcRenderer.invoke('products:addVariantsBulk', { productId, data }),
  addVariantToProduct: (productId, variant) =>
    invokeRemoteOrLocal('POST', '/api/products/add-variant', 'products:addVariant', { productId, variant }, { productId, variant }),
  getAllProductsWithVariants: () =>
    invokeRemoteOrLocal('GET', '/api/products', 'products:getAllWithVariants'),
  getByBarcode: (barcode) =>
    invokeRemoteOrLocal('GET', `/api/products/barcode/${encodeURIComponent(barcode)}`, 'products:getByBarcode', undefined, barcode),
  getProductByBarcode: (barcode) =>
    invokeRemoteOrLocal('GET', `/api/products/barcode/${encodeURIComponent(barcode)}`, 'products:getByBarcode', undefined, barcode),
  updateProduct: (productId, data) =>
    invokeRemoteOrLocal('POST', '/api/products/update', 'products:update', { productId, data }, { productId, data }),
  deleteProduct: (productId) =>
    invokeRemoteOrLocal('POST', '/api/products/delete', 'products:delete', { productId }, productId),
  updateVariant: (variantId, data) =>
    invokeRemoteOrLocal('POST', '/api/products/update-variant', 'variants:update', { variantId, data }, { variantId, data }),
  deleteVariant: (variantId) =>
    invokeRemoteOrLocal('POST', '/api/products/delete-variant', 'variants:delete', { variantId }, variantId),
  selectProductImage: () => ipcRenderer.invoke('products:selectImage'),
  getProductChangeLog: (query) => ipcRenderer.invoke('products:getChangeLog', query),
  getProductEditAccess: () => ipcRenderer.invoke('products:getEditAccess'),
  unlockProductEditing: (credentials) => ipcRenderer.invoke('products:unlockWithManager', credentials),
  lockProductEditing: () => ipcRenderer.invoke('products:lockEditing'),

  // Returns
  findSaleForReturn: (saleId) => invokeRemoteOrLocal('GET', `/api/returns/find-sale/${saleId}`, 'returns:findSale', undefined, saleId),
  processReturn: (data) => invokeRemoteOrLocal('POST', '/api/returns/process', 'returns:process', data, data),
  getRecentReturns: () => invokeRemoteOrLocal('GET', '/api/returns/recent', 'returns:getRecent'),

  // Backups
  backupNow: () => ipcRenderer.invoke('backup:now'),
restoreBackup: () => ipcRenderer.invoke('backup:restore'),
  getExternalBackupStatus: () => ipcRenderer.invoke('backup:getExternalStatus'),
  chooseExternalBackupFolder: () => ipcRenderer.invoke('backup:chooseExternalFolder'),
  clearExternalBackupFolder: () => ipcRenderer.invoke('backup:clearExternalFolder'),

  // Categories
  getAllCategories: () => invokeRemoteOrLocal('GET', '/api/categories', 'categories:getAll'),
  
  // Reports
  getReports: (period) => ipcRenderer.invoke('reports:get', period),
  getReportInvoices: (query) => ipcRenderer.invoke('reports:getInvoices', query),
  getLegalCaseReport: (period) => ipcRenderer.invoke('reports:getLegalCases', period),
  // Printing & cash drawer
  printReceipt: (sale, options) => ipcRenderer.invoke('print:receipt', { sale, options }),
  openCashDrawer: (options) => ipcRenderer.invoke('print:openCashDrawer', options),
  getPrinters: () => ipcRenderer.invoke('print:getPrinters'),
  printRaw: (rawBuffer, options) => ipcRenderer.invoke('print:raw', { rawBuffer, options }),
  cutPaper: (options) => ipcRenderer.invoke('print:cutPaper', options),
  printBarcodeLabel: (labelData) => ipcRenderer.invoke('print:barcodeLabel', labelData),
  printKitchenTicket: (ref) => ipcRenderer.invoke('print:kitchenTicket', ref),
  // Customers
  getAllCustomersWithStats: () => invokeRemoteOrLocal('GET', '/api/customers', 'customers:getAllWithStats'),
  addCustomer: (data) => invokeRemoteOrLocal('POST', '/api/customers/add', 'customers:add', data, data),
  addManualDebt: (data) => ipcRenderer.invoke('customers:addManualDebt', data),
  recordCustomerPayment: (data) => invokeRemoteOrLocal('POST', '/api/customers/payment', 'customers:recordPayment', data, data),
  getCustomerLedger: (customerId) => ipcRenderer.invoke('customers:getLedger', customerId),
  getCustomerRecentSales: (customerId, limit) => ipcRenderer.invoke('customers:getRecentSales', customerId, limit),
  syncCustomersToCloud: () => ipcRenderer.invoke('customers:syncCloud'),
  pullCustomersFromCloud: () => ipcRenderer.invoke('customers:pullCloud'),

  // Excel export

  exportCustomers: () => ipcRenderer.invoke('export:customers'),
exportInvoices: (period) => ipcRenderer.invoke('export:invoices', period),
exportEmployees: () => ipcRenderer.invoke('export:employees'),

  // Sales
  createSale: (saleData) => invokeRemoteOrLocal('POST', '/api/sales/create', 'sales:create', saleData, saleData),
  getKitchenOrders: () => invokeRemoteOrLocal('GET', '/api/sales/kitchen-orders', 'sales:getKitchenOrders'),
  updateKitchenOrderStatus: (saleId, status, roundId) => invokeRemoteOrLocal(
    'POST',
    '/api/sales/kitchen-orders/status',
    'sales:updateKitchenOrderStatus',
    { saleId, status, roundId },
    { saleId, status, roundId }
  ),
  previewBundlePromotions: (items) => ipcRenderer.invoke('sales:previewBundlePromotion', items),
  getBundlePromotions: () => ipcRenderer.invoke('promotions:getBundles'),
  saveBundlePromotions: (promotions) => ipcRenderer.invoke('promotions:saveBundles', promotions),
  getSaleById: (saleId) => invokeRemoteOrLocal('GET', `/api/sales/${saleId}`, 'sales:getById', undefined, saleId),

  // Suppliers & Purchases (الموردين وفواتير الشراء والآجل)
  addSupplier: (data) => ipcRenderer.invoke('suppliers:add', data),
  updateSupplier: (id, data) => ipcRenderer.invoke('suppliers:update', { id, data }),
  deleteSupplier: (id) => ipcRenderer.invoke('suppliers:delete', id),
  getAllSuppliersWithStats: () => ipcRenderer.invoke('suppliers:getAllWithStats'),
  getSupplierLedger: (supplierId) => ipcRenderer.invoke('suppliers:getLedger', supplierId),
  createPurchase: (data) => invokeRemoteOrLocal('POST', '/api/purchases/create', 'purchases:create', data, data),
  getAllPurchases: (filters) => ipcRenderer.invoke('purchases:getAll', filters),
  getPurchaseById: (id) => ipcRenderer.invoke('purchases:getById', id),
  recordSupplierPayment: (data) => ipcRenderer.invoke('purchases:recordPayment', data),
  getAllSupplierPayments: (limit) => ipcRenderer.invoke('purchases:getAllPayments', limit),
  getPurchasesSummaryKPIs: () => ipcRenderer.invoke('purchases:getSummaryKPIs'),

  // Shifts & Z-Report (إدارة الورديات وتقفيل الدرج)
  getCurrentShift: () => invokeRemoteOrLocal('GET', '/api/shifts/current', 'shifts:getCurrent'),
  getLastClosedShift: () => ipcRenderer.invoke('shifts:getLastClosed'),
  openShift: (data) => invokeRemoteOrLocal('POST', '/api/shifts/open', 'shifts:open', data, data),
  closeShift: (data) => invokeRemoteOrLocal('POST', '/api/shifts/close', 'shifts:close', data, data),
  getShiftXReport: (shiftId) => ipcRenderer.invoke('shifts:getXReport', shiftId),
  addShiftExpense: (data) => invokeRemoteOrLocal('POST', '/api/shifts/expense', 'shifts:addExpense', data, data),
  getShiftExpenses: (shiftId) => ipcRenderer.invoke('shifts:getExpenses', shiftId),
  getAllShifts: (filters) => ipcRenderer.invoke('shifts:getAll', filters),
  getShiftById: (shiftId) => ipcRenderer.invoke('shifts:getById', shiftId),
  getShiftsKPIs: () => ipcRenderer.invoke('shifts:getKPIs'),

  // Authentication & Recovery
  isSetupRequired: () => invokeAuth('auth:isSetupRequired'),
  getSetupStatus: () => invokeAuth('auth:getSetupStatus'),
  createInitialAdmin: (credentials) => ipcRenderer.invoke('auth:createInitialAdmin', credentials),
  login: (credentials) => invokeAuth('auth:login', credentials),
  verifyPassword: async (password, username) => {
    // Screen lock: a central-server branch has no local session, so there it signs in again with the same name.
    if (await ipcRenderer.invoke('central:isConfigured')) {
      await ipcRenderer.invoke('central:login', { username, password });
      return true;
    }
    return ipcRenderer.invoke('auth:verifyPassword', password);
  },
  logout: () => invokeAuth('auth:logout'),
  getSession: () => invokeAuth('auth:getSession'),
  refreshSession: () => invokeAuth('auth:refreshSession'),
  updateProfile: (data) => invokeAuth('auth:updateProfile', data),
  getMyProfile: () => invokeAuth('auth:getMyProfile'),
  saveMyProfile: (data) => invokeAuth('auth:saveMyProfile', data),
  changePassword: (newPassword) => invokeAuth('auth:changePassword', newPassword),
  getRecoveryChallenge: () => ipcRenderer.invoke('auth:getRecoveryChallenge'),
  resetAdminPasswordWithRecoveryKey: (data) => ipcRenderer.invoke('auth:resetWithRecoveryKey', data),
  resetAdminPasswordWithChallenge: (data) => ipcRenderer.invoke('auth:resetWithChallenge', data),
  onSecurityBreach: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('auth:securityBreach', listener);
    return () => ipcRenderer.removeListener('auth:securityBreach', listener);
  },
  reportSecurityBreach: (data) => ipcRenderer.invoke('auth:reportSecurityBreach', data),
  // Users & employees
  addCashier: (data) => ipcRenderer.invoke('users:add', data),
  selectUserImage: () => ipcRenderer.invoke('users:selectImage'),
  getAllUsers: () => ipcRenderer.invoke('users:getAll'),
  getEmployeeRoleOptions: () => ipcRenderer.invoke('users:getRoleOptions'),
  getUserDetails: (userId) => ipcRenderer.invoke('users:getDetails', userId),
  getUserActivity: (options) => ipcRenderer.invoke('users:getActivity', options),
  resetUserPassword: (data) => ipcRenderer.invoke('users:resetPassword', data),
  toggleUserActive: (userId) => ipcRenderer.invoke('users:toggleActive', userId),
  setUserBranch: (userId, branchId) => ipcRenderer.invoke('users:setBranch', userId, branchId),
  removeUser: (userId) => ipcRenderer.invoke('users:remove', userId),
  // Attendance & leave
  getAttendanceByDate: (date) =>
    invokeRemoteOrLocal('GET', `/api/attendance?date=${encodeURIComponent(date)}`, 'attendance:getByDate', undefined, date),
  getMyAttendanceStatus: () =>
    invokeRemoteOrLocal('GET', '/api/attendance/me/today', 'attendance:getMyTodayStatus'),
  getAttendanceSummary30Days: () =>
    invokeRemoteOrLocal('GET', '/api/attendance/summary-30-days', 'attendance:getLast30DaysSummary'),
  updateAttendanceSchedule: (data) =>
    invokeRemoteOrLocal('POST', '/api/attendance/schedule', 'attendance:updateSchedule', data, data),
  checkInEmployee: (data) =>
    invokeRemoteOrLocal('POST', '/api/attendance/check-in', 'attendance:checkIn', data, data),
  checkOutEmployee: (data) =>
    invokeRemoteOrLocal('POST', '/api/attendance/check-out', 'attendance:checkOut', data, data),
  getLeaveRequests: () =>
    invokeRemoteOrLocal('GET', '/api/leaves', 'leaves:getAll'),
  createLeaveRequest: (data) =>
    invokeRemoteOrLocal('POST', '/api/leaves', 'leaves:create', data, data),
  decideLeaveRequest: (data) =>
    invokeRemoteOrLocal('POST', '/api/leaves/decision', 'leaves:decide', data, data),

  // Cashier & User Audit Trail System
  getAuditLogs: (filters) => ipcRenderer.invoke('audit:getLogs', filters),
  getCashierAuditSummary: (userId) => ipcRenderer.invoke('audit:getCashierSummary', userId),
  logClientAuditAction: (data) => ipcRenderer.invoke('audit:logClientAction', data),

  // Store Settings & System Customization & Backup
  getSettings: () => ipcRenderer.invoke('settings:getAll'),
  saveSettings: (data) => ipcRenderer.invoke('settings:save', data),
  backupDatabase: () => ipcRenderer.invoke('settings:backup'),
  restoreDatabase: (options) => ipcRenderer.invoke('settings:restore', options),
  getLegalKeyStatus: () => ipcRenderer.invoke('settings:getLegalKeyStatus'),
  exportLegalRecoveryKey: (password) => ipcRenderer.invoke('settings:exportLegalRecoveryKey', password),
  uploadStoreLogo: () => ipcRenderer.invoke('settings:uploadLogo'),
  getCloudSyncStatus: () => ipcRenderer.invoke('cloudSync:getStatus'),
  configureCloudSync: (config) => ipcRenderer.invoke('cloudSync:configure', config),
  syncCloudNow: () => ipcRenderer.invoke('cloudSync:syncNow'),
  restoreCloudData: () => ipcRenderer.invoke('cloudSync:restore'),
  inspectCloudCertificate: () => ipcRenderer.invoke('cloudSync:inspectCertificate'),
  setCloudSyncPin: (enabled) => ipcRenderer.invoke('cloudSync:setPin', enabled === true),
  getCloudCustomerSyncDisclosure: () => ipcRenderer.invoke('settings:getCloudCustomerSyncDisclosure'),
  acceptCloudCustomerSyncDisclosure: () => ipcRenderer.invoke('settings:acceptCloudCustomerSyncDisclosure'),
  revokeCloudCustomerSyncDisclosure: () => ipcRenderer.invoke('settings:revokeCloudCustomerSyncDisclosure'),

  // License & Software Activation
  getLicenseStatus: () => ipcRenderer.invoke('license:getStatus'),
  activateSoftware: (key, acceptedEulaVersion) => ipcRenderer.invoke('license:activate', { key, acceptedEulaVersion }),
  getCertificate: () => ipcRenderer.invoke('license:getCertificate'),
  syncCertificate: () => ipcRenderer.invoke('license:syncCertificate'),
  getConnectionState: () => ipcRenderer.invoke('license:getConnection'),
  getLicenseAgreement: () => ipcRenderer.invoke('license:getAgreement'),
  exportAllData: (credentials) => ipcRenderer.invoke('license:exportData', credentials),
  previewLockedData: (payload) => ipcRenderer.invoke('license:previewData', payload),
  exportLockedTable: (payload) => ipcRenderer.invoke('license:exportTable', payload),
  releaseDataPreview: (viewerToken) => ipcRenderer.invoke('license:releaseDataPreview', viewerToken),
  onLicenseStatusChanged: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('license:statusChanged', listener);
    return () => ipcRenderer.removeListener('license:statusChanged', listener);
  },
  onLicenseVerificationFailed: (callback) => {
    const listener = (_event, error) => callback(error);
    ipcRenderer.on('license:verificationFailed', listener);
    return () => ipcRenderer.removeListener('license:verificationFailed', listener);
  },

  // Excel Import
  selectImportFile: () => ipcRenderer.invoke('import:selectFile'),
  importExcel: (data) => ipcRenderer.invoke('import:excel', data),
  downloadImportTemplate: (type) => ipcRenderer.invoke('import:downloadTemplate', type),
  getDroppedImportFilePath: (file) => webUtils.getPathForFile(file),

  // Real-time Notifications System
  getNotifications: (options) => ipcRenderer.invoke('notifications:getAll', options),
  getUnreadNotificationsCount: () => ipcRenderer.invoke('notifications:getUnreadCount'),
  markNotificationAsRead: (id) => ipcRenderer.invoke('notifications:markAsRead', id),
  markAllNotificationsAsRead: () => ipcRenderer.invoke('notifications:markAllAsRead'),
  sendTestNotification: () => ipcRenderer.invoke('notifications:sendTest'),
  clearAllNotifications: () => ipcRenderer.invoke('notifications:clearAll'),
  onNotificationReceived: (callback) => {
    const subscription = (_event, notification) => callback(notification);
    ipcRenderer.on('notification:received', subscription);
    return () => ipcRenderer.removeListener('notification:received', subscription);
  },
  onNotificationClicked: (callback) => {
    const subscription = (_event, notification) => callback(notification);
    ipcRenderer.on('notification:clicked', subscription);
    return () => ipcRenderer.removeListener('notification:clicked', subscription);
  },

  // Loyalty points
  getLoyaltySettings: () => ipcRenderer.invoke('loyalty:getSettings'),
  getLoyaltyPoints: (customerId) => ipcRenderer.invoke('loyalty:getCustomerPoints', customerId),
  getLoyaltyHistory: (customerId) => ipcRenderer.invoke('loyalty:getHistory', customerId),
  adjustLoyaltyPoints: (customerId, delta, note) => ipcRenderer.invoke('loyalty:adjust', { customerId, delta, note }),

  // Delivery apps
  getDeliveryOrders: (status) => ipcRenderer.invoke('delivery:getOrders', status),
  getDeliveryInbox: () => ipcRenderer.invoke('delivery:getInboxInfo'),
  addDeliveryOrder: (payload) => ipcRenderer.invoke('delivery:addOrder', payload),
  updateDeliveryOrderDetails: (id, data) => ipcRenderer.invoke('delivery:updateOrderDetails', { id, data }),
  acceptDeliveryOrder: (id, mappings) => ipcRenderer.invoke('delivery:acceptOrder', { id, mappings }),
  rejectDeliveryOrder: (id, reason) => ipcRenderer.invoke('delivery:rejectOrder', { id, reason }),

  // Restaurant Tables
  getTables: () => invokeShared('tables:getTables'),
  addTable: (name) => invokeShared('tables:addTable', name),
  removeTable: (tableId) => invokeShared('tables:removeTable', tableId),
  openTableTab: (tableId) => invokeShared('tables:openTab', tableId),
  getOpenTableTab: (tabId) => invokeShared('tables:getOpenTab', tabId),
  sendTableRound: (tabId, items) => invokeShared('tables:sendRound', { tabId, items }),
  printTableCheck: (tabId) => invokeShared('tables:printCheck', tabId),
  voidTableItem: (itemId, reason) => invokeShared('tables:voidItem', { itemId, reason }),
  moveTableTab: (tabId, toTableId) => invokeShared('tables:moveTab', { tabId, toTableId }),
  cancelTableTab: (tabId) => invokeShared('tables:cancelTab', tabId),
  getReservations: (date) => invokeShared('tables:getReservations', date),
  getUpcomingReservations: () => invokeShared('tables:getUpcomingReservations'),
  createReservation: (data) => invokeShared('tables:createReservation', data),
  updateReservation: (id, data) => invokeShared('tables:updateReservation', { id, data }),
  setReservationStatus: (id, status) => invokeShared('tables:setReservationStatus', { id, status }),
  seatReservation: (id, tableId) => invokeShared('tables:seatReservation', { id, tableId }),
  getRecipe: (variantId) => ipcRenderer.invoke('products:getRecipe', variantId),
  setRecipe: (variantId, ingredients) => ipcRenderer.invoke('products:setRecipe', { variantId, ingredients }),
  getFoodCostReport: (range) => ipcRenderer.invoke('reports:getFoodCost', range),
  getWasteReasons: () => ipcRenderer.invoke('waste:getReasons'),
  recordWaste: (data) => ipcRenderer.invoke('waste:record', data),
  getWasteReport: (range) => ipcRenderer.invoke('waste:getReport', range),

  // Subscriptions & Packages
  getAllPackages: () => ipcRenderer.invoke('subscriptions:getAllPackages'),
  createPackage: (data) => ipcRenderer.invoke('subscriptions:createPackage', data),
  updatePackage: (id, packageData) => ipcRenderer.invoke('subscriptions:updatePackage', { id, packageData }),
  deletePackage: (packageId) => ipcRenderer.invoke('subscriptions:deletePackage', packageId),
  getAllSubscriptions: (filters) => ipcRenderer.invoke('subscriptions:getAll', filters),
  getActiveSubscriptionByCustomer: (customerId) => ipcRenderer.invoke('subscriptions:getActiveByCustomer', customerId),
  subscribeCustomer: (data) => ipcRenderer.invoke('subscriptions:subscribeCustomer', data),
  consumeSubscriptionCredit: (subscriptionId, creditsDeducted, saleId, notes) => ipcRenderer.invoke('subscriptions:consumeCredit', { subscriptionId, creditsDeducted, saleId, notes }),
  freezeSubscription: (subscriptionId, reason, days) => ipcRenderer.invoke('subscriptions:freeze', { subscriptionId, reason, days }),
  unfreezeSubscription: (subscriptionId) => ipcRenderer.invoke('subscriptions:unfreeze', subscriptionId),
  renewSubscription: (subscriptionId, payment) => ipcRenderer.invoke('subscriptions:renew', { subscriptionId, payment }),
  getSubscriptionStats: () => ipcRenderer.invoke('subscriptions:getStats'),
  getGymTrainers: (filters) => ipcRenderer.invoke('subscriptions:getGymTrainers', filters),
  createGymTrainer: (data) => ipcRenderer.invoke('subscriptions:createGymTrainer', data),
  updateGymTrainer: (id, data) => ipcRenderer.invoke('subscriptions:updateGymTrainer', { id, data }),
  getGymWeek: (filters) => ipcRenderer.invoke('subscriptions:getGymWeek', filters),
  createGymClass: (data) => ipcRenderer.invoke('subscriptions:createGymClass', data),
  deactivateGymClass: (id) => ipcRenderer.invoke('subscriptions:deactivateGymClass', id),
  getGymClassRoster: (filters) => ipcRenderer.invoke('subscriptions:getGymClassRoster', filters),
  bookGymClass: (data) => ipcRenderer.invoke('subscriptions:bookGymClass', data),
  setGymAttendance: (data) => ipcRenderer.invoke('subscriptions:setGymAttendance', data),
  cancelGymBooking: (id) => ipcRenderer.invoke('subscriptions:cancelGymBooking', id),
  getGymPtPackages: () => ipcRenderer.invoke('subscriptions:getGymPtPackages'),
  createGymPtPackage: (data) => ipcRenderer.invoke('subscriptions:createGymPtPackage', data),
  logGymPtSession: (id) => ipcRenderer.invoke('subscriptions:logGymPtSession', id),
  changeGymPtTrainer: (data) => ipcRenderer.invoke('subscriptions:changeGymPtTrainer', data),
  checkGymEntry: (code, gate) => ipcRenderer.invoke('subscriptions:checkGymEntry', { code, gate }),
  getGymGateOverview: () => ipcRenderer.invoke('subscriptions:getGymGateOverview'),
  registerGymSession: (subscriptionId) => ipcRenderer.invoke('subscriptions:registerGymSession', subscriptionId),
  setGymCapacity: (value) => ipcRenderer.invoke('subscriptions:setGymCapacity', value),
  getGymAttendanceReport: (filters) => ipcRenderer.invoke('subscriptions:getGymAttendanceReport', filters),
  getGymMemberProfile: (customerId) => ipcRenderer.invoke('subscriptions:getGymMemberProfile', customerId),
  saveGymMemberProfile: (customerId, data) => ipcRenderer.invoke('subscriptions:saveGymMemberProfile', { customerId, data }),
  getUpgradeQuote: (subscriptionId, packageId) => ipcRenderer.invoke('subscriptions:getUpgradeQuote', { subscriptionId, packageId }),
  upgradeSubscription: (subscriptionId, packageId, payment) => ipcRenderer.invoke('subscriptions:upgrade', { subscriptionId, packageId, payment }),
  transferSubscription: (subscriptionId, toCustomerId) => ipcRenderer.invoke('subscriptions:transfer', { subscriptionId, toCustomerId }),
  getGymVisitSummary: () => ipcRenderer.invoke('subscriptions:getGymVisitSummary'),
  getGymMemberProfiles: () => ipcRenderer.invoke('subscriptions:getGymMemberProfiles'),
  getGymMemberCode: (customerId) => ipcRenderer.invoke('subscriptions:getGymMemberCode', customerId),
  getGymMemberCheckins: (customerId, filters) => ipcRenderer.invoke('subscriptions:getGymMemberCheckins', { customerId, filters }),

  // Commissions & Incentives Engine
  getAllCommissionRules: () => ipcRenderer.invoke('commissions:getAllRules'),
  createCommissionRule: (ruleData) => ipcRenderer.invoke('commissions:createRule', ruleData),
  updateCommissionRule: (id, ruleData) => ipcRenderer.invoke('commissions:updateRule', { id, ruleData }),
  toggleCommissionRule: (ruleId) => ipcRenderer.invoke('commissions:toggleRule', ruleId),
  deleteCommissionRule: (ruleId) => ipcRenderer.invoke('commissions:deleteRule', ruleId),
  getAllCommissionEarnings: (filters) => ipcRenderer.invoke('commissions:getAllEarnings', filters),
  payoutCommissionEarnings: (userId, amount, paymentMethod, notes) => ipcRenderer.invoke('commissions:payoutEarnings', { userId, amount, paymentMethod, notes }),
  getCommissionSummary: () => ipcRenderer.invoke('commissions:getSummary'),

  // Payroll & Employee Salaries
  getAllPayrollPeriods: () => ipcRenderer.invoke('payroll:getAllPeriods'),
  getPayrollDetails: (periodId) => ipcRenderer.invoke('payroll:getDetails', periodId),
  generatePayrollPeriod: (data) => ipcRenderer.invoke('payroll:generatePeriod', data),
  payEmployeeSalary: (itemId, paymentData) => ipcRenderer.invoke('payroll:payEmployee', { itemId, paymentData }),
  approvePayrollPeriod: (periodId) => ipcRenderer.invoke('payroll:approvePeriod', periodId),
  deletePayrollPeriod: (periodId) => ipcRenderer.invoke('payroll:deletePeriod', periodId),
  previewPayrollPeriod: (data) => ipcRenderer.invoke('payroll:previewPeriod', data),
  payPayrollPeriod: (periodId, paymentData) => ipcRenderer.invoke('payroll:payPeriod', { periodId, paymentData }),
  getAllSalaryAdvances: (userId) => ipcRenderer.invoke('payroll:getAllAdvances', userId),
  createSalaryAdvance: (data) => ipcRenderer.invoke('payroll:createAdvance', data),

  // Salon & Barbershop Management APIs
  getAllSalonChairs: () => ipcRenderer.invoke('salon:getAllChairs'),
  createSalonChair: (data) => ipcRenderer.invoke('salon:createChair', data),
  updateSalonChair: (id, data) => ipcRenderer.invoke('salon:updateChair', { id, data }),
  setSalonChairStatus: (id, status) => ipcRenderer.invoke('salon:setChairStatus', { id, status }),
  deleteSalonChair: (id) => ipcRenderer.invoke('salon:deleteChair', id),

  getAllSalonServices: (category) => ipcRenderer.invoke('salon:getAllServices', category),
  createSalonService: (data) => ipcRenderer.invoke('salon:createService', data),
  updateSalonService: (id, data) => ipcRenderer.invoke('salon:updateService', { id, data }),
  deleteSalonService: (id) => ipcRenderer.invoke('salon:deleteService', id),

  getAllSalonPackages: () => ipcRenderer.invoke('salon:getAllPackages'),
  createSalonPackage: (data) => ipcRenderer.invoke('salon:createPackage', data),
  subscribeCustomerToSalonPackage: (data) => ipcRenderer.invoke('salon:subscribePackage', data),
  getCustomerActiveSalonSubscriptions: (customerId) => ipcRenderer.invoke('salon:getCustomerSubscriptions', customerId),
  setSalonPackageActive: (id, active) => ipcRenderer.invoke('salon:setPackageActive', { id, active }),
  setSalonCouponActive: (id, active) => ipcRenderer.invoke('salon:setCouponActive', { id, active }),

  getSalonAppointments: (filters) => ipcRenderer.invoke('salon:getAppointments', filters),
  createSalonAppointment: (data) => ipcRenderer.invoke('salon:createAppointment', data),
  updateSalonAppointmentStatus: (id, status, saleId) => ipcRenderer.invoke('salon:updateAppointmentStatus', { id, status, saleId }),
  getSalonWhatsAppReminderLink: (appointmentId) => ipcRenderer.invoke('salon:getWhatsAppReminderLink', appointmentId),

  logSalonServiceSale: (data) => ipcRenderer.invoke('salon:logServiceSale', data),
  getSalonStylistCommissions: (filters) => ipcRenderer.invoke('salon:getStylistCommissions', filters),

  // Live Chair Linkage, Barbers, Coupons & Tips
  seatSalonChair: (data) => ipcRenderer.invoke('salon:seatCustomerOnChair', data),
  vacateSalonChair: (chairId) => ipcRenderer.invoke('salon:vacateChair', chairId),
  completeSalonChairService: (data) => ipcRenderer.invoke('salon:completeChairService', data),
  getSalonBarbersWithStats: (filters) => ipcRenderer.invoke('salon:getBarbersWithStats', filters),
  getSalonStylistDetailedLedger: (stylistId, filters) => ipcRenderer.invoke('salon:getStylistDetailedLedger', { stylistId, filters }),
  getAllSalonCoupons: () => ipcRenderer.invoke('salon:getAllCoupons'),
  createSalonCoupon: (data) => ipcRenderer.invoke('salon:createCoupon', data),
  deleteSalonCoupon: (id) => ipcRenderer.invoke('salon:deleteCoupon', id),
  applySalonCoupon: (code, amount) => ipcRenderer.invoke('salon:applyCoupon', { code, amount }),
  getSalonTipPoolSummary: (filters) => ipcRenderer.invoke('salon:getTipPoolSummary', filters),

  // Legal Cases Module (قطاع المحاماة)
  getCaseLawyers: () => ipcRenderer.invoke('cases:getCaseLawyers'),
  checkCaseConflicts: (data) => ipcRenderer.invoke('cases:checkConflicts', data),
  searchLegal: (query) => ipcRenderer.invoke('cases:searchLegal', query),
  getClientTrustAccount: (customerId) => ipcRenderer.invoke('cases:getTrustAccount', customerId),
  withdrawClientTrust: (data) => ipcRenderer.invoke('cases:withdrawTrust', data),
  getUnbilledForCase: (caseId) => ipcRenderer.invoke('cases:getUnbilledForCase', caseId),
  getCaseFeeInvoices: (caseId) => ipcRenderer.invoke('cases:getFeeInvoices', caseId),
  getCaseFeeInvoice: (id) => ipcRenderer.invoke('cases:getFeeInvoice', id),
  createCaseFeeInvoice: (data) => ipcRenderer.invoke('cases:createFeeInvoice', data),
  voidCaseFeeInvoice: (id) => ipcRenderer.invoke('cases:voidFeeInvoice', id),
  printCaseFeeInvoice: (id) => ipcRenderer.invoke('cases:printFeeInvoice', id),
  sendCaseFeeInvoiceToEta: (id) => ipcRenderer.invoke('cases:sendFeeInvoiceToEta', id),
  getCourts: (filters = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
    const query = params.toString();
    return invokeRemoteOrLocal(
      'GET',
      `/api/courts${query ? `?${query}` : ''}`,
      'courts:getAll',
      undefined,
      filters,
    );
  },
  getCourtById: (id) => invokeRemoteOrLocal('GET', `/api/courts/${encodeURIComponent(id)}`, 'courts:getById', undefined, id),
  createCourt: (data) => invokeRemoteOrLocal('POST', '/api/courts', 'courts:create', data, data),
  updateCourt: (id, data) => invokeRemoteOrLocal('PUT', `/api/courts/${encodeURIComponent(id)}`, 'courts:update', data, { id, data }),
  deactivateCourt: (id) => invokeRemoteOrLocal('DELETE', `/api/courts/${encodeURIComponent(id)}`, 'courts:deactivate', undefined, id),
  getCourtsOverview: () => ipcRenderer.invoke('courts:getOverview'), // case files are local, so per-court stats come from this device
  getCourtProfile: (id) => ipcRenderer.invoke('courts:getProfile', id),
  readCourtsImportFile: () => ipcRenderer.invoke('courts:readImportFile'), // the file is always on this device
  getAllCases: (filters) => ipcRenderer.invoke('cases:getAllCases', filters),
  getCaseById: (id) => ipcRenderer.invoke('cases:getCaseById', id),
  createCase: (data) => ipcRenderer.invoke('cases:createCase', data),
  updateCase: (id, data) => ipcRenderer.invoke('cases:updateCase', { id, data }),
  deleteCase: (id) => ipcRenderer.invoke('cases:deleteCase', id),
  getCasesSummaryStats: () => ipcRenderer.invoke('cases:getCasesSummaryStats'),
  getCaseStatusCounts: (filters) => ipcRenderer.invoke('cases:getCaseStatusCounts', filters),
  getCasesByClientId: (clientId) => ipcRenderer.invoke('cases:getCasesByClientId', clientId),
  getLegalClientInteractions: (customerId) => ipcRenderer.invoke('cases:getLegalClientInteractions', customerId),
  addLegalClientInteraction: (data) => ipcRenderer.invoke('cases:addLegalClientInteraction', data),
  getCustomerPowerOfAttorneys: (customerId) => ipcRenderer.invoke('cases:getCustomerPowerOfAttorneys', customerId),
  createCustomerPowerOfAttorney: (customerId, data) => ipcRenderer.invoke('cases:createCustomerPowerOfAttorney', { customerId, data }),
  updateCustomerPowerOfAttorney: (id, data) => ipcRenderer.invoke('cases:updateCustomerPowerOfAttorney', { id, data }),
  deleteCustomerPowerOfAttorney: (id) => ipcRenderer.invoke('cases:deleteCustomerPowerOfAttorney', id),
  recordSessionOutcome: (sessionId, data) => ipcRenderer.invoke('cases:recordSessionOutcome', { sessionId, data }),
  getLegalClientsOverview: (date) => ipcRenderer.invoke('cases:getLegalClientsOverview', date),
  setLegalClientArchived: (customerId, archived) => ipcRenderer.invoke('cases:setLegalClientArchived', { customerId, archived }),
  updateLegalClientProfile: (customerId, profile) => ipcRenderer.invoke('cases:updateLegalClientProfile', { customerId, profile }),
  getLawFirmDashboard: (date) => ipcRenderer.invoke('cases:getLawFirmDashboard', date),

  getCaseSessions: (caseId) => ipcRenderer.invoke('cases:getSessionsByCaseId', caseId),
  getAllUpcomingCourtSessions: (filters) => ipcRenderer.invoke('cases:getAllUpcomingSessions', filters),
  getCourtSessionById: (id) => ipcRenderer.invoke('cases:getSessionById', id),
  createCourtSession: (data) => ipcRenderer.invoke('cases:createSession', data),
  updateCourtSession: (id, data) => ipcRenderer.invoke('cases:updateSession', { id, data }),
  deleteCourtSession: (id) => ipcRenderer.invoke('cases:deleteSession', id),
  getDailyCourtDocket: (date) => ipcRenderer.invoke('cases:getDailyDocket', date),
  checkDueCourtSessionReminders: (hoursAhead) => ipcRenderer.invoke('cases:checkDueCourtSessionReminders', hoursAhead),
  getCaseTasks: (caseId) => ipcRenderer.invoke('cases:getTasksByCaseId', caseId),
  createCaseTask: (data) => ipcRenderer.invoke('cases:createTask', data),
  updateCaseTask: (id, data) => ipcRenderer.invoke('cases:updateTask', { id, data }),
  deleteCaseTask: (id) => ipcRenderer.invoke('cases:deleteTask', id),
  getCaseFinancialBreakdown: (caseId) => ipcRenderer.invoke('cases:getCaseFinancialBreakdown', caseId),
  printCaseFinancialReceipt: (financialId) => ipcRenderer.invoke('cases:printFinancialReceipt', financialId),

  getCaseDocuments: (caseId) => ipcRenderer.invoke('cases:getDocumentsByCaseId', caseId),
  selectCaseDocumentFile: () => ipcRenderer.invoke('cases:selectDocumentFile'),
  createCaseDocument: (data) => ipcRenderer.invoke('cases:createDocument', data),
  updateCaseDocument: (id, data) => ipcRenderer.invoke('cases:updateDocument', { id, data }),
  deleteCaseDocument: (id) => ipcRenderer.invoke('cases:deleteDocument', id),
  getCaseDocumentVersions: (id) => ipcRenderer.invoke('cases:getDocumentVersions', id),
  openCaseDocument: (id, version) => ipcRenderer.invoke('cases:openDocument', { id, version }),
  restoreCaseDocumentVersion: (id, version) => ipcRenderer.invoke('cases:restoreDocumentVersion', { id, version }),
  downloadCaseDocument: (id, fileName, version) => ipcRenderer.invoke('cases:downloadDocument', { id, fileName, version }),

  getCaseFinancials: (caseId) => ipcRenderer.invoke('cases:getFinancialsByCaseId', caseId),
  createCaseFinancial: (data) => ipcRenderer.invoke('cases:createFinancial', data),
  updateCaseFinancial: (id, data) => ipcRenderer.invoke('cases:updateFinancial', { id, data }),
  deleteCaseFinancial: (id) => ipcRenderer.invoke('cases:deleteFinancial', id),

  getCaseTimeLogs: (caseId) => ipcRenderer.invoke('cases:getTimeLogsByCaseId', caseId),
  createCaseTimeLog: (data) => ipcRenderer.invoke('cases:createTimeLog', data),
  updateCaseTimeLog: (id, data) => ipcRenderer.invoke('cases:updateTimeLog', { id, data }),
  deleteCaseTimeLog: (id) => ipcRenderer.invoke('cases:deleteTimeLog', id),

  // Supermarket & Grocery APIs (محرك السوبر ماركت والبقالة المتقدم)
  getGroceryBatchBoard: (filter) => ipcRenderer.invoke('grocery:getBatchBoard', filter),
  writeOffGroceryBatch: (data) => ipcRenderer.invoke('grocery:writeOffBatch', data),
  resolveGroceryBarcode: (input) => ipcRenderer.invoke('grocery:resolveBarcode', input),
  parseGroceryScaleBarcode: (barcode) => ipcRenderer.invoke('grocery:parseScaleBarcode', barcode),
  parseGroceryQuickMultiplier: (input) => ipcRenderer.invoke('grocery:parseQuickMultiplier', input),
  getGroceryUnits: (variantId) => ipcRenderer.invoke('grocery:getUnits', variantId),
  getGroceryUnitByBarcode: (barcode) => ipcRenderer.invoke('grocery:getUnitByBarcode', barcode),
  createGroceryUnit: (data) => ipcRenderer.invoke('grocery:createUnit', data),
  updateGroceryUnit: (id, data) => ipcRenderer.invoke('grocery:updateUnit', { id, data }),
  deleteGroceryUnit: (id) => ipcRenderer.invoke('grocery:deleteUnit', id),
  getGroceryBatches: (variantId) => ipcRenderer.invoke('grocery:getBatches', variantId),
  createGroceryBatch: (data) => ipcRenderer.invoke('grocery:createBatch', data),
  getGroceryExpiringBatches: (daysAhead) => ipcRenderer.invoke('grocery:getExpiringBatches', daysAhead),
  getGroceryExpiredBatches: () => ipcRenderer.invoke('grocery:getExpiredBatches'),
  getGroceryExpirySummary: (daysAhead) => ipcRenderer.invoke('grocery:getExpirySummary', daysAhead),
  getGroceryScaleConfig: () => ipcRenderer.invoke('grocery:getScaleConfig'),
  saveGroceryScaleConfig: (data) => ipcRenderer.invoke('grocery:saveScaleConfig', data),
  setGroceryVariantPlu: (data) => ipcRenderer.invoke('grocery:setVariantPlu', data),
  getGrocerySpeedKeys: () => ipcRenderer.invoke('grocery:getSpeedKeys'),
  createGrocerySpeedKey: (data) => ipcRenderer.invoke('grocery:createSpeedKey', data),
  deleteGrocerySpeedKey: (id) => ipcRenderer.invoke('grocery:deleteSpeedKey', id),
  setGrocerySoldByWeight: (data) => ipcRenderer.invoke('grocery:setSoldByWeight', data),

  // Egyptian e-invoice (الفاتورة الإلكترونية - مصلحة الضرائب)
  getEInvoiceConfig: () => ipcRenderer.invoke('einvoice:getConfig'),
  saveEInvoiceConfig: (data) => ipcRenderer.invoke('einvoice:saveConfig', data),
  getEInvoiceQueue: (filters) => ipcRenderer.invoke('einvoice:getQueue', filters),
  previewEInvoiceDocument: (saleId) => ipcRenderer.invoke('einvoice:previewDocument', saleId),
  submitPendingEInvoices: () => ipcRenderer.invoke('einvoice:submitPending'),
  resubmitEInvoiceDocument: (id) => ipcRenderer.invoke('einvoice:resubmitDocument', id),
  getEInvoiceItemCodes: (filters) => ipcRenderer.invoke('einvoice:getItemCodes', filters),
  setEInvoiceItemCode: (variantId, code) => ipcRenderer.invoke('einvoice:setItemCode', { variantId, code }),



  // CRM & Customer Communications Center
  getUnifiedTimeline: (customerId) => ipcRenderer.invoke('crm:getUnifiedTimeline', customerId),
  addCRMInteraction: (data) => ipcRenderer.invoke('crm:addInteraction', data),
  createCRMOpportunity: (data) => ipcRenderer.invoke('crm:createOpportunity', data),
  getAllCRMOpportunities: (filters) => ipcRenderer.invoke('crm:getAllOpportunities', filters),
  getCRMQuotes: (opportunityId) => ipcRenderer.invoke('crm:getQuotes', opportunityId),
  getCRMQuote: (id) => ipcRenderer.invoke('crm:getQuote', id),
  searchCRMQuoteItems: (term) => ipcRenderer.invoke('crm:searchQuoteItems', term),
  previewCRMQuote: (data) => ipcRenderer.invoke('crm:previewQuote', data),
  printCRMQuote: (id) => ipcRenderer.invoke('crm:printQuote', id),
  createCRMQuote: (data) => ipcRenderer.invoke('crm:createQuote', data),
  setCRMQuoteStatus: (id, status) => ipcRenderer.invoke('crm:setQuoteStatus', { id, status }),
  convertCRMQuoteToSale: (data) => ipcRenderer.invoke('crm:convertQuoteToSale', data),
  getCRMCalendar: (from, to) => ipcRenderer.invoke('crm:getCalendar', { from, to }),
  findCRMDuplicates: (kind) => ipcRenderer.invoke('crm:findDuplicates', kind),
  previewCRMMerge: (kind, keepId, dropIds) => ipcRenderer.invoke('crm:previewMerge', { kind, keep_id: keepId, drop_ids: dropIds }),
  mergeCRMRecords: (kind, keepId, dropId) => ipcRenderer.invoke('crm:mergeRecords', { kind, keep_id: keepId, drop_id: dropId }),
  getCRMReports: (from, to) => ipcRenderer.invoke('crm:getReports', from ? { from, to } : undefined),
  printCRMReport: (from, to) => ipcRenderer.invoke('crm:printReport', { from, to }),
  exportCRMReport: (from, to) => ipcRenderer.invoke('crm:exportReport', { from, to }),
  updateCRMOpportunityStage: (id, stage) => ipcRenderer.invoke('crm:updateOpportunityStage', { id, stage }),
  updateCustomerRatingAndTier: (customerId, rating, tier) => ipcRenderer.invoke('crm:updateRatingAndTier', { customerId, rating, tier }),
  checkCRMDueReminders: () => ipcRenderer.invoke('crm:checkDueReminders'),
  getCRMCampaigns: () => ipcRenderer.invoke('crm:getCampaigns'),
  createCRMCampaign: (data) => ipcRenderer.invoke('crm:createCampaign', data),
  getCRMCampaignAudience: (campaignId) => ipcRenderer.invoke('crm:getCampaignAudience', campaignId),
  createCRMCampaignReminders: (campaignId) => ipcRenderer.invoke('crm:createCampaignReminders', campaignId),
  getCRMCompanies: () => ipcRenderer.invoke('crm:getCompanies'),
  getCRMAssignees: () => ipcRenderer.invoke('crm:getAssignees'),
  createCRMCompany: (data) => ipcRenderer.invoke('crm:createCompany', data),
  updateCRMCompany: (data) => ipcRenderer.invoke('crm:updateCompany', data),
  getCRMLeads: (filters) => ipcRenderer.invoke('crm:getLeads', filters),
  createCRMLead: (data) => ipcRenderer.invoke('crm:createLead', data),
  updateCRMLead: (data) => ipcRenderer.invoke('crm:updateLead', data),
  deleteCRMLead: (leadId) => ipcRenderer.invoke('crm:deleteLead', leadId),
  updateCRMLeadStatus: (leadId, status) => ipcRenderer.invoke('crm:updateLeadStatus', { leadId, status }),
  convertCRMLead: (leadId) => ipcRenderer.invoke('crm:convertLead', leadId),
  getCRMPipelineStages: () => ipcRenderer.invoke('crm:getPipelineStages'),
  createCRMPipelineStage: (data) => ipcRenderer.invoke('crm:createPipelineStage', data),
  updateCRMPipelineStage: (data) => ipcRenderer.invoke('crm:updatePipelineStage', data),
  createCRMAdvancedOpportunity: (data) => ipcRenderer.invoke('crm:createAdvancedOpportunity', data),
  getDailyMessages: () => ipcRenderer.invoke('crm:getDailyMessages'),
  markDailyMessageSent: (kind, refId) => ipcRenderer.invoke('crm:markDailyMessageSent', { kind, refId }),
  getDailyMessageTemplates: () => ipcRenderer.invoke('crm:getDailyMessageTemplates'),
  saveDailyMessageTemplates: (templates) => ipcRenderer.invoke('crm:saveDailyMessageTemplates', templates),
  moveCRMOpportunity: (opportunityId, stageId, lostReason) => ipcRenderer.invoke('crm:moveOpportunity', { opportunity_id: opportunityId, stage_id: stageId, lost_reason: lostReason }),
  assignCRMOpportunity: (opportunityId, ownerUserId) => ipcRenderer.invoke('crm:assignOpportunity', {
    opportunity_id: opportunityId,
    owner_user_id: ownerUserId || null,
  }),
  getCRMActivities: (filters) => ipcRenderer.invoke('crm:getActivities', filters),
  createCRMActivity: (data) => ipcRenderer.invoke('crm:createActivity', data),
  completeCRMActivity: (activityId) => ipcRenderer.invoke('crm:completeActivity', activityId),
  getCRMNotes: (recordType, recordId) => ipcRenderer.invoke('crm:getNotes', { recordType, recordId }),
  createCRMNote: (data) => ipcRenderer.invoke('crm:createNote', data),
  getCRMAttachments: (recordType, recordId) => ipcRenderer.invoke('crm:getAttachments', { recordType, recordId }),
  selectCRMFileAttachment: (recordType, recordId) => ipcRenderer.invoke('crm:selectAttachment', { recordType, recordId }),
  openCRMAttachment: (attachmentId) => ipcRenderer.invoke('crm:openAttachment', attachmentId),
  setCRMRecordTags: (data) => ipcRenderer.invoke('crm:setTags', data),
  getCRMRecordTags: (recordType, recordId) => ipcRenderer.invoke('crm:getTags', { recordType, recordId }),
  getCRMSavedFilters: (entityType) => ipcRenderer.invoke('crm:getSavedFilters', entityType),
  saveCRMSavedFilter: (data) => ipcRenderer.invoke('crm:saveFilter', data),
  getCRMAuditLog: (entityType, entityId) => ipcRenderer.invoke('crm:getAuditLog', { entityType, entityId }),
  setCRMCustomerConsent: (customerId, consent) => ipcRenderer.invoke('crm:setConsent', { customerId, ...consent }),
  getCRMCustomerRelationships: (customerId) => ipcRenderer.invoke('crm:getCustomerRelationships', customerId),
  createCRMCustomerRelationship: (data) => ipcRenderer.invoke('crm:createCustomerRelationship', data),
  anonymizeCRMCustomer: (customerId) => ipcRenderer.invoke('crm:anonymizeCustomer', customerId),
  createCRMCustomField: (data) => ipcRenderer.invoke('crm:createCustomField', data),
  getCRMCustomFields: (entityType) => ipcRenderer.invoke('crm:getCustomFields', entityType),
  updateCRMCustomField: (data) => ipcRenderer.invoke('crm:updateCustomField', data),
  deleteCRMCustomField: (fieldId) => ipcRenderer.invoke('crm:deleteCustomField', fieldId),
  reorderCRMCustomFields: (entityType, orderedIds) => ipcRenderer.invoke('crm:reorderCustomFields', { entityType, orderedIds }),
  setCRMCustomFieldValues: (entityType, recordId, values) => ipcRenderer.invoke('crm:setCustomFieldValues', { entityType, recordId, values }),
  getCRMCustomFieldValues: (entityType, recordId) => ipcRenderer.invoke('crm:getCustomFieldValues', { entityType, recordId }),
  getCRMAutomationRules: () => ipcRenderer.invoke('crm:getAutomationRules'),
  saveCRMStaleOpportunityRule: (data) => ipcRenderer.invoke('crm:saveStaleOpportunityRule', data),
  importCRMLeads: () => ipcRenderer.invoke('crm:importLeads'),
  exportCRMRecords: (entityType) => ipcRenderer.invoke('crm:exportRecords', entityType),

  // Webhooks (outgoing signed POSTs on sales, returns and new customers)
  getWebhooks: () => ipcRenderer.invoke('webhooks:getAll'),
  createWebhook: (data) => ipcRenderer.invoke('webhooks:create', data),
  updateWebhook: (data) => ipcRenderer.invoke('webhooks:update', data),
  deleteWebhook: (id) => ipcRenderer.invoke('webhooks:delete', id),
  testWebhook: (id) => ipcRenderer.invoke('webhooks:test', id),

  // Resilience & Central Nervous Backbone Engine
  getSystemBackboneHealth: () => ipcRenderer.invoke('resilience:getHealth'),

  // Enterprise Dynamic Framework (Modules, Profiles, Attributes, Automations & RBAC)
  // Auto workshop: vehicles, work orders (parts + labor), service reminders
  searchVehicles: (q) => invokeShared('enterprise:searchVehicles', q),
  getVehiclesOverview: (filters) => invokeShared('enterprise:getVehiclesOverview', filters),
  deactivateVehicle: (id) => invokeShared('enterprise:deactivateVehicle', id),
  createVehicle: (data) => invokeShared('enterprise:createVehicle', data),
  updateVehicle: (id, data) => invokeShared('enterprise:updateVehicle', { id, data }),
  receiveVehicle: (data) => invokeShared('enterprise:receiveVehicle', data),
  getVehicleCheckIn: (orderId) => invokeShared('enterprise:getVehicleCheckIn', orderId),
  printVehicleCheckIn: (orderId) => invokeShared('enterprise:printVehicleCheckIn', orderId),
  getTrackingEndpoints: () => invokeShared('enterprise:getTrackingEndpoints'),
  setTrackingEndpoints: (payload) => invokeShared('enterprise:setTrackingEndpoints', payload),
  createTrackingLink: (orderId) => invokeShared('enterprise:createTrackingLink', orderId),
  setTrackingExpiry: (orderId, days) => invokeShared('enterprise:setTrackingExpiry', { orderId, days }),
  revokeTrackingLink: (orderId) => invokeShared('enterprise:revokeTrackingLink', orderId),
  previewTracking: (orderId) => invokeShared('enterprise:previewTracking', orderId),
  getWorkOrderPhotos: (orderId) => invokeShared('enterprise:getWorkOrderPhotos', orderId),
  addWorkOrderUpdate: (orderId, data) => invokeShared('enterprise:addWorkOrderUpdate', { orderId, data }),
  addWorkOrderPhoto: (orderId, data) => invokeShared('enterprise:addWorkOrderPhoto', { orderId, data }),
  removeWorkOrderPhoto: (id) => invokeShared('enterprise:removeWorkOrderPhoto', id),
  setWorkOrderLineDone: (lineId, done) => invokeShared('enterprise:setWorkOrderLineDone', { lineId, done }),
  findVehicleByPlate: (plate) => invokeShared('enterprise:findVehicleByPlate', plate),
  getVehicleProfile: (id) => invokeShared('enterprise:getVehicleProfile', id),
  addOdometerReading: (vehicleId, data) => invokeShared('enterprise:addOdometerReading', { vehicleId, data }),
  markReminderSent: (id) => invokeShared('enterprise:markReminderSent', id),
  getVehicleHistory: (id) => invokeShared('enterprise:getVehicleHistory', id),
  getWorkOrderBoard: (filters) => invokeShared('enterprise:getWorkOrderBoard', filters),
  getWorkOrders: (filters) => invokeShared('enterprise:getWorkOrders', filters),
  getWorkOrder: (id) => invokeShared('enterprise:getWorkOrder', id),
  openWorkOrder: (data) => invokeShared('enterprise:openWorkOrder', data),
  updateWorkOrder: (id, data) => invokeShared('enterprise:updateWorkOrder', { id, data }),
  addWorkOrderLine: (orderId, data) => invokeShared('enterprise:addWorkOrderLine', { orderId, data }),
  removeWorkOrderLine: (lineId) => invokeShared('enterprise:removeWorkOrderLine', lineId),
  setWorkOrderLineQuantity: (lineId, quantity) => invokeShared('enterprise:setWorkOrderLineQuantity', { lineId, quantity }),
  setWorkOrderLinePrice: (lineId, price) => invokeShared('enterprise:setWorkOrderLinePrice', { lineId, price }),
  printWorkOrderEstimate: (orderId) => invokeShared('enterprise:printWorkOrderEstimate', orderId),
  getLaborPresets: () => invokeShared('enterprise:getLaborPresets'),
  saveLaborPresets: (list) => invokeShared('enterprise:saveLaborPresets', list),
  orderMissingParts: (orderId, data) => invokeShared('enterprise:orderMissingParts', { orderId, data }),
  collectWorkOrder: (orderId, data) => invokeShared('enterprise:collectWorkOrder', { orderId, ...data }),
  getCustomerWorkshopProfile: (id) => invokeShared('enterprise:getCustomerWorkshopProfile', id),
  getOrderProfit: (orderId) => invokeShared('enterprise:getOrderProfit', orderId),
  setPartCost: (variantId, cost) => invokeShared('enterprise:setPartCost', { variantId, cost }),
  setLaborCostPerHour: (value) => invokeShared('enterprise:setLaborCostPerHour', value),
  getPartsOrderDraft: (orderId) => invokeShared('enterprise:getPartsOrderDraft', orderId),
  getPartsOrder: (id) => invokeShared('enterprise:getPartsOrder', id),
  receivePartsOrder: (id) => invokeShared('enterprise:receivePartsOrder', id),
  cancelPartsOrder: (id) => invokeShared('enterprise:cancelPartsOrder', id),
  setWorkOrderStatus: (id, status, opts = {}) => invokeShared('enterprise:setWorkOrderStatus', { id, status, ...opts }),
  addServiceReminder: (vehicleId, data) => invokeShared('enterprise:addServiceReminder', { vehicleId, data }),
  completeServiceReminder: (id) => invokeShared('enterprise:completeServiceReminder', id),
  getDueServiceReminders: () => invokeShared('enterprise:getDueServiceReminders'),
  getWorkshopReport: (filters) => invokeShared('enterprise:getWorkshopReport', filters),
  exportWorkshopReport: (filters) => invokeShared('enterprise:exportWorkshopReport', filters),
  getMaintenanceDashboard: (filters) => invokeShared('enterprise:getMaintenanceDashboard', filters),
  saveMaintenanceRules: (rules) => invokeShared('enterprise:saveMaintenanceRules', rules),
  setMaintenanceRuleActive: (id, active) => invokeShared('enterprise:setMaintenanceRuleActive', { id, active }),
  saveMaintenanceTemplate: (text) => invokeShared('enterprise:saveMaintenanceTemplate', text),
  previewMaintenanceMessage: (payload) => invokeShared('enterprise:previewMaintenanceMessage', payload),
  sendMaintenanceReminder: (key) => invokeShared('enterprise:sendMaintenanceReminder', key),
  sendMaintenanceReminders: (keys) => invokeShared('enterprise:sendMaintenanceReminders', keys),
  bookMaintenanceReminder: (key, date) => invokeShared('enterprise:bookMaintenanceReminder', { key, date }),
  getSystemModules: () => invokeShared('enterprise:getModules'),
  setModuleEnabled: (key, isEnabled) => invokeShared('enterprise:setModuleEnabled', { key, isEnabled }),
  getBusinessProfiles: () => invokeShared('enterprise:getProfiles'),
  getActiveBusinessProfile: () => invokeShared('enterprise:getActiveProfile'),
  getActiveBusinessConfiguration: () => invokeShared('enterprise:getActiveConfiguration'),
  setActiveBusinessProfile: (profileKey) => invokeShared('enterprise:setActiveProfile', profileKey),
  getAttributeDefinitions: (profileKey) => invokeShared('enterprise:getAttributeDefs', profileKey),
  createAttributeDefinition: (data) => invokeShared('enterprise:createAttributeDef', data),
  getVariantAttributeValues: (variantId) => invokeShared('enterprise:getVariantAttributeValues', variantId),
  saveVariantAttributeValues: (variantId, valuesMap) => invokeShared('enterprise:saveVariantAttributeValues', { variantId, valuesMap }),
  getAutomationRules: () => invokeShared('enterprise:getAutomations'),
  createAutomationRule: (data) => invokeShared('enterprise:createAutomation', data),
  setAutomationRuleEnabled: (id, isEnabled) => invokeShared('enterprise:setAutomationEnabled', { id, isEnabled }),
  getPermissionCatalog: () => invokeShared('enterprise:getPermissionCatalog'),
  getSystemRoles: () => invokeShared('enterprise:getRoles'),
  createSystemRole: (payload) => invokeShared('enterprise:createRole', payload),
  setRolePermissions: (roleKey, permissions) => invokeShared('enterprise:setRolePermissions', { roleKey, permissions }),

  // Branches, warehouses, stock transfers and inventory control
  getInventoryBranches: () => invokeRemoteOrLocal('GET', '/api/inventory/branches', 'inventory:getBranches'),
  createInventoryBranch: (data) => invokeRemoteOrLocal('POST', '/api/inventory/branches', 'inventory:createBranch', data, data),
  updateInventoryBranch: (id, data) => invokeRemoteOrLocal('PUT', `/api/inventory/branches/${id}`, 'inventory:updateBranch', data, { id, data }),
  getInventoryWarehouses: (branchId) => invokeRemoteOrLocal('GET', branchId == null
    ? '/api/inventory/warehouses'
    : `/api/inventory/warehouses?branchId=${encodeURIComponent(branchId)}`, 'inventory:getWarehouses', undefined, branchId),
  createInventoryWarehouse: (data) => invokeRemoteOrLocal('POST', '/api/inventory/warehouses', 'inventory:createWarehouse', data, data),
  updateInventoryWarehouse: (id, data) => invokeRemoteOrLocal('PUT', `/api/inventory/warehouses/${id}`, 'inventory:updateWarehouse', data, { id, data }),
  getInventoryStock: (filters = {}) => {
    const params = new URLSearchParams();
    if (filters.warehouseId != null) params.set('warehouseId', filters.warehouseId);
    if (filters.lowStockOnly) params.set('lowStockOnly', 'true');
    if (filters.search) params.set('search', filters.search);
    const query = params.toString();
    return invokeRemoteOrLocal('GET', `/api/inventory/stock${query ? `?${query}` : ''}`, 'inventory:getStock', undefined, filters);
  },
  getInventoryMovements: (filters = {}) => {
    const params = new URLSearchParams();
    for (const key of ['warehouseId', 'variantId', 'limit']) {
      if (filters[key] != null) params.set(key, filters[key]);
    }
    const query = params.toString();
    return invokeRemoteOrLocal('GET', `/api/inventory/movements${query ? `?${query}` : ''}`, 'inventory:getMovements', undefined, filters);
  },
  getInventoryTransfers: () => invokeRemoteOrLocal('GET', '/api/inventory/transfers', 'inventory:getTransfers'),
  transferInventoryStock: (data) => invokeRemoteOrLocal('POST', '/api/inventory/transfers', 'inventory:transfer', data, data),
  adjustInventoryStock: (data) => invokeRemoteOrLocal('POST', '/api/inventory/adjust', 'inventory:adjust', data, data),
  setInventoryReorderLevel: (data) => invokeRemoteOrLocal('POST', '/api/inventory/reorder-level', 'inventory:setReorderLevel', data, data),
  countInventoryStock: (data) => invokeRemoteOrLocal('POST', '/api/inventory/count', 'inventory:count', data, data),
  getAppointmentResources: (filters = {}) => {
    const query = new URLSearchParams({ activeOnly: String(Boolean(filters.activeOnly)) }).toString();
    return invokeRemoteOrLocal('GET', `/api/appointments/resources?${query}`, 'appointments:getResources', undefined, filters);
  },
  getAppointmentResource: (id) => invokeRemoteOrLocal('GET', `/api/appointments/resources/${id}`, 'appointments:getResource', undefined, id),
  saveAppointmentResource: (data) => invokeRemoteOrLocal('POST', '/api/appointments/resources', 'appointments:saveResource', data, data),
  removeAppointmentResource: (id) => invokeRemoteOrLocal('POST', '/api/appointments/resources/delete', 'appointments:removeResource', { id }, id),
  getAppointmentServices: (filters = {}) => {
    const query = new URLSearchParams({ activeOnly: String(Boolean(filters.activeOnly)) }).toString();
    return invokeRemoteOrLocal('GET', `/api/appointments/services?${query}`, 'appointments:getServices', undefined, filters);
  },
  saveAppointmentService: (data) => invokeRemoteOrLocal('POST', '/api/appointments/services', 'appointments:saveService', data, data),
  getAppointmentHolidays: (filters = {}) => {
    const params = new URLSearchParams();
    if (filters.fromDate) params.set('fromDate', filters.fromDate);
    if (filters.toDate) params.set('toDate', filters.toDate);
    const query = params.toString();
    return invokeRemoteOrLocal('GET', `/api/appointments/holidays${query ? `?${query}` : ''}`, 'appointments:getHolidays', undefined, filters);
  },
  saveAppointmentHoliday: (data) => invokeRemoteOrLocal('POST', '/api/appointments/holidays', 'appointments:saveHoliday', data, data),
  removeAppointmentHoliday: (id) => invokeRemoteOrLocal('POST', '/api/appointments/holidays/delete', 'appointments:removeHoliday', { id }, id),
  getAppointmentHolidayConflicts: (data) => invokeRemoteOrLocal('POST', '/api/appointments/holidays/conflicts', 'appointments:holidayConflicts', data, data),
  removeAppointmentService: (id) => invokeRemoteOrLocal('POST', '/api/appointments/services/delete', 'appointments:removeService', { id }, id),
  getAppointments: (filters = {}) => {
    const params = new URLSearchParams();
    for (const key of ['from', 'to', 'status']) {
      if (filters[key]) params.set(key, filters[key]);
    }
    const query = params.toString();
    return invokeRemoteOrLocal('GET', `/api/appointments/list${query ? `?${query}` : ''}`, 'appointments:getAll', undefined, filters);
  },
  createAppointment: (data) => invokeRemoteOrLocal('POST', '/api/appointments/create', 'appointments:create', data, data),
  updateAppointmentStatus: (id, status) => invokeRemoteOrLocal('POST', '/api/appointments/status', 'appointments:updateStatus', { id, status }, { id, status }),
  rescheduleAppointment: (id, data) => invokeRemoteOrLocal('POST', '/api/appointments/reschedule', 'appointments:reschedule', { id, data }, { id, data }),
  getCentralServerConfig: () => ipcRenderer.invoke('central:getConfig'),
  configureCentralServer: (baseUrl) => ipcRenderer.invoke('central:configure', baseUrl),
  setCentralWarehouse: (warehouseId) => ipcRenderer.invoke('central:setWarehouse', warehouseId),
  testCentralServerConnection: (baseUrl) => ipcRenderer.invoke('central:testConnection', baseUrl),
  getCentralServerFingerprint: (baseUrl) => ipcRenderer.invoke('central:getServerFingerprint', baseUrl),
  getReviewPromptStatus: (options) => ipcRenderer.invoke('reviews:getPromptStatus', options),
  getMyReview: () => ipcRenderer.invoke('reviews:get'),
  saveMyReview: (review) => ipcRenderer.invoke('reviews:save', review),
  syncReviews: () => ipcRenderer.invoke('reviews:sync'),

  // High-Performance Load Balancer Diagnostics & Multi-Worker Engine
  getLoadBalancerDiagnostics: () => ipcRenderer.invoke('system:getLoadBalancerDiagnostics'),

  // Multi-Terminal LAN Hub & Server Engine
  getLanStatus: () => ipcRenderer.invoke('lan:getStatus'),
  getLanLocalIps: () => ipcRenderer.invoke('lan:getLocalIps'),
  startLanServer: (port) => ipcRenderer.invoke('lan:start', { port }),
  stopLanServer: () => ipcRenderer.invoke('lan:stop'),
  openLanFirewall: (port) => ipcRenderer.invoke('lan:openFirewall', { port }),
  testLanConnection: (targetUrl) => ipcRenderer.invoke('lan:testConnection', targetUrl),
  autoDiscoverLanServers: (timeoutMs) => ipcRenderer.invoke('lan:autoDiscover', { timeoutMs }),
  getLanRealtimeStatus: () => ipcRenderer.invoke('lan:getRealtimeStatus'),
  onLanRealtimeEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const subscription = (_event, data) => callback(data);
    ipcRenderer.on('lan:realtime-event', subscription);
    return () => ipcRenderer.removeListener('lan:realtime-event', subscription);
  },

  // Screen Designer & UI Customization Engine
  getUIConfig: (scope, roleOrUserId) => ipcRenderer.invoke('uiConfig:get', { scope, roleOrUserId }),
  saveUIConfig: (scope, config, roleOrUserId) => ipcRenderer.invoke('uiConfig:save', { scope, config, roleOrUserId }),
  resetUIConfig: (scope, roleOrUserId) => ipcRenderer.invoke('uiConfig:reset', { scope, roleOrUserId }),
  exportUIConfig: () => ipcRenderer.invoke('uiConfig:export'),
  importUIConfig: (configData) => ipcRenderer.invoke('uiConfig:import', configData),
  getAvailableWidgets: (scope) => ipcRenderer.invoke('uiConfig:getWidgets', scope),
  reorderUIItems: (scope, itemIds, roleOrUserId) => ipcRenderer.invoke('uiConfig:reorder', { scope, itemIds, roleOrUserId }),


  // Screen Designer: rate-limit notice
  onRateLimitBlocked: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, notice) => {
      callback({
        retryAfterMs: Math.max(1000, Number(notice?.retryAfterMs) || 40000),
        reason: notice?.reason === 'server_busy' ? 'server_busy' : 'rate_limit',
      });
    };
    ipcRenderer.on('system:rateLimitBlocked', listener);
    return () => ipcRenderer.removeListener('system:rateLimitBlocked', listener);
  },

  // AI Assistant agent (tool-using chat; write actions wait for confirmation)
  askAIAgent: (payload) => ipcRenderer.invoke('ai:askAgent', payload),
  confirmAIAgentProposal: (id) => ipcRenderer.invoke('ai:confirmAgentProposal', { id }),
  discardAIAgentProposal: (id) => ipcRenderer.invoke('ai:discardAgentProposal', { id }),
  getStockoutForecast: (options) => ipcRenderer.invoke('ai:predictStockouts', options),
  getPurchaseSuggestions: (options) => ipcRenderer.invoke('ai:suggestPurchases', options),
  getDeadStockReport: (options) => ipcRenderer.invoke('ai:analyzeDeadStock', options),
  getSalesAnomalies: (options) => ipcRenderer.invoke('ai:detectAnomalies', options),

  // Adaptive Intelligence & Smart Assistant
  trackAdaptiveEvent: (payload) => ipcRenderer.invoke('adaptive:trackEvent', payload),
  getAdaptiveRecommendations: (payload) => ipcRenderer.invoke('adaptive:getRecommendations', payload),
  checkAdaptiveAnomaly: (payload) => ipcRenderer.invoke('adaptive:checkAnomaly', payload),
  verifySupplierInvoice: (payload) => ipcRenderer.invoke('adaptive:verifySupplierInvoice', payload),
  getSupplierStats: (payload) => ipcRenderer.invoke('adaptive:getSupplierStats', payload),
  getPosSmartDefaults: (payload) => ipcRenderer.invoke('adaptive:getPosSmartDefaults', payload),
  getDynamicLowStock: (payload) => ipcRenderer.invoke('adaptive:getDynamicLowStock', payload),
  getSectorIntelligenceProfile: (payload) => ipcRenderer.invoke('adaptive:getSectorProfile', payload),
  evaluateSectorOperation: (payload) => ipcRenderer.invoke('adaptive:evaluateSectorOperation', payload),
  refreshAdaptiveModels: (payload) => ipcRenderer.invoke('adaptive:refreshModels', payload),
  auditBenfordLedger: (payload) => ipcRenderer.invoke('adaptive:auditBenfordLedger', payload),
  evaluateShiftTheftRisk: (payload) => ipcRenderer.invoke('adaptive:evaluateShiftTheftRisk', payload),
  getCrossSellRecommendations: (payload) => ipcRenderer.invoke('adaptive:getCrossSellRecommendations', payload),
  predictCashRunway: (payload) => ipcRenderer.invoke('adaptive:predictCashRunway', payload),
  getSmartInsights: (payload) => ipcRenderer.invoke('insights:getSmartInsights', payload),
  getOwnerDigest: (payload) => ipcRenderer.invoke('insights:getOwnerDigest', payload),
  dismissInsight: (payload) => ipcRenderer.invoke('insights:dismissInsight', payload),
  snoozeInsight: (payload) => ipcRenderer.invoke('insights:snoozeInsight', payload),
  getMonthlySavings: () => ipcRenderer.invoke('insights:getMonthlySavings'),
  getMenuEngineering: () => ipcRenderer.invoke('insights:getMenuEngineering'),
  getWeeklyForecast: (payload) => ipcRenderer.invoke('insights:getWeeklyForecast', payload),
  getBranchComparison: () => ipcRenderer.invoke('insights:getBranchComparison'),
  getDigestSettings: () => ipcRenderer.invoke('insights:getDigestSettings'),
  setDigestSettings: (payload) => ipcRenderer.invoke('insights:setDigestSettings', payload),
  createPurchaseDrafts: (payload) => ipcRenderer.invoke('ai:createPurchaseDrafts', payload),
  evaluateGymMemberChurnRisk: (payload) => ipcRenderer.invoke('gymIntelligence:evaluateMemberChurnRisk', payload),
  evaluateGymPeakHours: (payload) => ipcRenderer.invoke('gymIntelligence:evaluatePeakHours', payload),
  calculateLegalDeadlines: (payload) => ipcRenderer.invoke('legalIntelligence:calculateStatutoryDeadlines', payload),
  evaluateLegalCaseProfitability: (payload) => ipcRenderer.invoke('legalIntelligence:evaluateCaseProfitability', payload),
  getFirmCriticalLegalDeadlines: (payload) => ipcRenderer.invoke('legalIntelligence:getFirmCriticalDeadlines', payload),

  // Onboarding Wizard APIs
  getOnboardingState: () => ipcRenderer.invoke('onboarding:getState'),
  getOnboardingPresets: () => ipcRenderer.invoke('onboarding:getPresets'),
  getOnboardingPreset: (sectorKey) => ipcRenderer.invoke('onboarding:getPreset', sectorKey),
  activateOnboardingPreset: (payload) => ipcRenderer.invoke('onboarding:activatePreset', payload),
  updateOnboardingState: (stateData) => ipcRenderer.invoke('onboarding:updateState', stateData),
  previewOnboardingCatalog: (previewData) => ipcRenderer.invoke('onboarding:preview', previewData),
  provisionOnboarding: (payload) => ipcRenderer.invoke('onboarding:provision', payload),
  resetOnboarding: () => ipcRenderer.invoke('onboarding:reset'),

  // Mobile Camera Scanner Bridge
  getMobileScannerStatus: (preferredIp) => ipcRenderer.invoke('mobileScanner:getStatus', { preferredIp }),
  startMobileScanner: (preferredIp) => ipcRenderer.invoke('mobileScanner:start', { preferredIp }),
  stopMobileScanner: () => ipcRenderer.invoke('mobileScanner:stop'),
  resetMobileScannerToken: (preferredIp) => ipcRenderer.invoke('mobileScanner:resetToken', { preferredIp }),
  openMobileScannerFirewall: () => ipcRenderer.invoke('mobileScanner:openFirewall'),
  ackMobileScannerScan: (payload) => ipcRenderer.invoke('mobileScanner:ackScan', payload),
  onMobileBarcodeScanned: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, scan) => callback(scan);
    ipcRenderer.on('mobileScanner:barcode', listener);
    return () => ipcRenderer.removeListener('mobileScanner:barcode', listener);
  },
  onMobileScannerStatusChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('mobileScanner:statusChanged', listener);
    return () => ipcRenderer.removeListener('mobileScanner:statusChanged', listener);
  },
});