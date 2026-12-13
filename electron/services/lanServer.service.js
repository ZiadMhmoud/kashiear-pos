const { logInfo } = require('./logInfo');
/**
 * Kashiear POS - High-Performance Multi-Terminal LAN Server
 * Powered by Node.js native HTTP module (Zero external dependencies).
 * Allows Kashiear to act as a Master Server for multiple Cashier Terminals on the local network.
 */

const https = require('node:https');
const os = require('node:os');
const dgram = require('node:dgram');
const { exec } = require('node:child_process');

const authService = require('./auth.service');
const { getPermissionForApi } = require('../security/permissions');
const productsService = require('./products.service');
const salesService = require('./sales.service');
const shiftsService = require('./shifts.service');
const returnsService = require('./returns.service');
const reportsService = require('./reports.service');
const customersService = require('./customers.service');
const notificationsService = require('./notifications.service');
const { getAllCategories } = require('./categories.service');
const { logError } = require('./logger.service');
const inventoryService = require('./inventory.service');
const inventoryRepo = require('../repositories/inventory.repository');
const appointmentsService = require('./appointments.service');
const kitchenService = require('./kitchen.service');
const lanEventBroadcaster = require('./realtime/LanEventBroadcaster');
require('../listeners/realtime.listener');
const { getRegisteredHandler, getRateLimitedAction } = require('../handlers/safeHandle');
const { getPermissionForChannel } = require('../security/permissions');
const { applyCorsPolicy } = require('../security/corsPolicy');
const { verifyCsrfRequest, generateCsrfToken } = require('../security/csrfProtection');
const { parseWithZod, loginBodySchema } = require('../validators/zod');
const { parseJsonBody, sendCompressedJSON } = require('../utils/httpCompression');
const {
  checkActionRateLimit,
  checkRequestActionRateLimit,
  tryAcquireRequestSlot,
} = require('./rateLimiter');

let httpsServer = null;
let serverStartTime = null;
let requestCount = 0;
let serverPort = 5000;
let httpsPort  = 5443;
let certificatePath = null;
let certificateFingerprint = null;
let discoveryBeaconSocket = null;
const DISCOVERY_BEACON_PORT = 41234;

/**
 * Start UDP discovery beacon so remote cashiers can auto-discover this master server in 1 click
 */
function startDiscoveryBeacon(securePort, fingerprint) {
  stopDiscoveryBeacon();
  try {
    discoveryBeaconSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    discoveryBeaconSocket.on('error', () => {
      // Graceful silence on interface or port collision
    });

    discoveryBeaconSocket.on('message', (msg, rinfo) => {
      try {
        const text = msg.toString('utf8');
        if (text.includes('KASHIEAR_DISCOVER') || text.includes('FOX_DISCOVER')) {
          const ips = getLocalIpAddresses();
          const primaryIp = ips[0]?.address || '127.0.0.1';
          const payload = JSON.stringify({
            type: 'KASHIEAR_OFFER',
            serverName: `الكاشير الرئيسي (${os.hostname()})`,
            hostname: os.hostname(),
            httpsPort: securePort,
            ip: primaryIp,
            url: `https://${primaryIp}:${securePort}`,
            fingerprint,
          });
          const buf = Buffer.from(payload, 'utf8');
          discoveryBeaconSocket.send(buf, 0, buf.length, rinfo.port, rinfo.address);
        }
      } catch {}
    });

    discoveryBeaconSocket.bind(DISCOVERY_BEACON_PORT, '0.0.0.0', () => {
      try {
        discoveryBeaconSocket.setBroadcast(true);
      } catch {}
    });
  } catch {}
}

/**
 * Stop UDP discovery beacon
 */
function stopDiscoveryBeacon() {
  if (discoveryBeaconSocket) {
    try {
      discoveryBeaconSocket.close();
    } catch {}
    discoveryBeaconSocket = null;
  }
}

/**
 * Client-side UDP probe: broadcasts to LAN to find active Kashiear master servers in 50-800ms
 */
function discoverLanServers(timeoutMs = 800) {
  return new Promise((resolve) => {
    let client = null;
    let resolved = false;
    const discovered = [];

    const finish = () => {
      if (resolved) return;
      resolved = true;
      if (client) {
        try {
          client.close();
        } catch {}
      }
      resolve(discovered);
    };

    try {
      client = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      client.on('error', () => finish());

      client.on('message', (msg) => {
        try {
          const data = JSON.parse(msg.toString('utf8'));
          if (data && data.type === 'KASHIEAR_OFFER' && data.url) {
            if (!discovered.some((d) => d.url === data.url)) {
              discovered.push(data);
            }
          }
        } catch {}
      });

      client.bind(0, '0.0.0.0', () => {
        try {
          client.setBroadcast(true);
          const pingBuf = Buffer.from(JSON.stringify({ type: 'KASHIEAR_DISCOVER' }), 'utf8');
          client.send(pingBuf, 0, pingBuf.length, DISCOVERY_BEACON_PORT, '255.255.255.255');
        } catch {}
        setTimeout(finish, timeoutMs);
      });
    } catch {
      finish();
    }
  });
}

/**
 * Retrieve all local IPv4 addresses for LAN connection
 */
function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];

  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({
          interface: name,
          address: iface.address,
        });
      }
    }
  }

  if (ips.length === 0) {
    ips.push({ interface: 'loopback', address: '127.0.0.1' });
  }

  return ips;
}

/**
 * Helper to send compact/gzipped JSON responses for local LAN clients
 */
function sendJSON(res, statusCode, data) {
  sendCompressedJSON(res, statusCode, data);
}

/**
 * Parse incoming JSON request body (supports gzip/deflate, max 10MB)
 */
function parseBody(req) {
  return parseJsonBody(req, 10 * 1024 * 1024);
}

/**
 * Extract and verify bearer token from Authorization header
 */
function authenticateRequest(req) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    // Full check, not just the signature: the account must still exist, be
    // active and have the same password the token was issued for.
    try {
      return authService.getSessionByToken(token);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Core Request Dispatcher for REST API
 */
async function handleApiRequest(req, res) {
  requestCount++;
  const releaseSlot = tryAcquireRequestSlot();
  if (!releaseSlot) {
    res.setHeader('Retry-After', '1');
    return sendJSON(res, 503, { error: 'الخادم مشغول حاليًا، يرجى المحاولة بعد لحظات' });
  }
  res.once('finish', releaseSlot);
  res.once('close', releaseSlot);

  const parsedUrl = new URL(req.url, 'https://localhost');
  const pathname = parsedUrl.pathname || '';
  const method = req.method.toUpperCase();
  const query = Object.fromEntries(parsedUrl.searchParams.entries());

  // Customer car tracking public portal (/t/<token>), gated by 128-bit token + rate limit over HTTPS.
  if (pathname.startsWith('/t/')) {
    return require('./localTrackingServer.service').handleRequest(req, res);
  }

  if (!applyCorsPolicy(req, res)) {
    return sendJSON(res, 403, { error: 'هذا المصدر غير مسموح له بالاتصال بالخادم' });
  }
  if (method === 'OPTIONS') {
    return;
  }

  const csrfResult = verifyCsrfRequest(req);
  if (!csrfResult.valid) {
    return sendJSON(res, 403, {
      error: csrfResult.message || 'تم رفض الطلب للاشتباه في هجوم CSRF',
      code: csrfResult.code,
    });
  }

  try {
    const actionLimit = await checkRequestActionRateLimit(req, authenticateRequest(req)?.id);
    if (actionLimit && !actionLimit.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(actionLimit.retryAfterMs / 1000)));
      return sendJSON(res, 429, {
        error: 'تم إيقاف هذه العملية مؤقتًا بسبب تكرار المحاولة. يرجى الانتظار قبل إعادة المحاولة.',
        retryAfterMs: actionLimit.retryAfterMs,
      });
    }

    // -------------------------------------------------------------
    // Health & System Information
    // -------------------------------------------------------------
    if (pathname === '/api/health' || pathname === '/api/ping') {
      return sendJSON(res, 200, {
        status: 'online',
        name: 'Kashiear POS LAN Master Server',
        version: '1.0.0',
        uptime: serverStartTime ? Math.floor((Date.now() - serverStartTime) / 1000) : 0,
        requestCount,
      });
    }

    // -------------------------------------------------------------
    // CSRF Token Endpoint
    // -------------------------------------------------------------
    if ((pathname === '/api/csrf-token' || pathname === '/api/auth/csrf-token') && method === 'GET') {
      const token = generateCsrfToken();
      res.setHeader('X-CSRF-Token', token);
      return sendJSON(res, 200, { csrfToken: token });
    }

    // -------------------------------------------------------------
    // Authentication
    // -------------------------------------------------------------
    if (pathname === '/api/auth/login' && method === 'POST') {
      const { username, password } = parseWithZod(loginBodySchema, await parseBody(req));
      const normalizedUser = String(username || '').trim().toLowerCase();
      if (normalizedUser) {
        const accountLimit = await checkActionRateLimit(`account:${normalizedUser}`, 'POST /api/auth/login');
        if (!accountLimit.allowed) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil(accountLimit.retryAfterMs / 1000))));
          return sendJSON(res, 429, {
            error: 'تم إيقاف تسجيل الدخول لهذا الحساب مؤقتًا بسبب كثرة المحاولات',
            retryAfterMs: accountLimit.retryAfterMs,
          });
        }
      }
      // The terminal keeps its token; it is never stored under a caller key here,
      // so no other client can reach this session by naming that key.
      // Each terminal sends its own id, so one account cannot be open on two terminals at once.
      const deviceId = String(req.headers['x-device-id'] || '').slice(0, 64) || null;
      const result = authService.login(username, password, 'lan-api', { remember: false, deviceId });
      let defaultWarehouseId = null;
      try {
        defaultWarehouseId = inventoryRepo.getDefaultWarehouseId();
      } catch {}
      return sendJSON(res, 200, {
        ...result,
        defaultWarehouseId,
      });
    }

    if (pathname === '/api/auth/session' && method === 'GET') {
      const token = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
      const session = authService.getSessionByToken(token);
      let defaultWarehouseId = null;
      try {
        defaultWarehouseId = inventoryRepo.getDefaultWarehouseId();
      } catch {}
      return sendJSON(res, 200, { session, defaultWarehouseId });
    }

    // The terminal's centralClient asks for these (session check, own profile).
    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = authenticateRequest(req);
      if (!user) return sendJSON(res, 401, { error: 'انتهت الجلسة أو بيانات الدخول غير صالحة' });
      let defaultWarehouseId = null;
      try {
        defaultWarehouseId = inventoryRepo.getDefaultWarehouseId();
      } catch {}
      return sendJSON(res, 200, { user, defaultWarehouseId });
    }

    if (pathname === '/api/auth/profile' && (method === 'GET' || method === 'PUT')) {
      const token = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
      if (!token || !authenticateRequest(req)) {
        return sendJSON(res, 401, { error: 'انتهت الجلسة أو بيانات الدخول غير صالحة' });
      }
      const profile = method === 'GET'
        ? authService.getMyProfile(token)
        : authService.saveMyProfile(await parseBody(req), token);
      return sendJSON(res, 200, { profile });
    }

    if (pathname === '/api/auth/refresh' && method === 'POST') {
      const authHeader = req.headers['authorization'] || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';
      const session = authenticateRequest(req);
      if (!token || !session) {
        return sendJSON(res, 401, { error: 'انتهت الجلسة أو بيانات الدخول غير صالحة' });
      }
      const refreshedToken = require('./session.service').refreshToken(token);
      return sendJSON(res, 200, {
        token: refreshedToken,
        user: authService.getSessionByToken(refreshedToken),
      });
    }

    if (pathname === '/api/auth/profile' && method === 'POST') {
      const authHeader = req.headers['authorization'] || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';
      if (!token || !authenticateRequest(req)) {
        return sendJSON(res, 401, { error: 'انتهت الجلسة أو بيانات الدخول غير صالحة' });
      }
      const result = authService.updateProfile(await parseBody(req), token);
      require('./session.service').invalidateToken(token);
      return sendJSON(res, 200, result);
    }

    if (pathname === '/api/auth/change-password' && method === 'POST') {
      const authHeader = req.headers['authorization'] || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';
      if (!token || !authenticateRequest(req)) {
        return sendJSON(res, 401, { error: 'انتهت الجلسة أو بيانات الدخول غير صالحة' });
      }
      const body = await parseBody(req);
      const result = authService.changePassword(body.password, token);
      require('./session.service').invalidateToken(token);
      return sendJSON(res, 200, result);
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const authHeader = req.headers['authorization'] || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';
      if (!token || !authenticateRequest(req)) {
        return sendJSON(res, 401, { error: 'انتهت الجلسة أو بيانات الدخول غير صالحة' });
      }
      require('./session.service').invalidateToken(token);
      return sendJSON(res, 200, { success: true });
    }

    const session = authenticateRequest(req);
    if (!session) {
      return sendJSON(res, 401, { error: 'يلزم تسجيل الدخول عبر الخادم المركزي' });
    }

    const requestedWarehouseId = req.headers['x-branch-warehouse-id'];
    let requestSession = { ...session, centralRequest: true };
    const permission = getPermissionForApi(pathname, method);
    if (requestedWarehouseId != null) {
      const warehouseId = Number(requestedWarehouseId);
      if (!Number.isSafeInteger(warehouseId) || warehouseId <= 0) {
        return sendJSON(res, 400, { error: 'معرف مخزن الفرع غير صالح' });
      }
      const warehouse = inventoryRepo.getWarehouses().find((item) => (
        item.id === warehouseId && item.is_active && item.branch_active
      ));
      if (!warehouse) {
        return sendJSON(res, 403, { error: 'المخزن المخصص لهذا الجهاز غير نشط أو غير موجود' });
      }
      // The header is only a selector: a non-admin may use it only inside their own branch.
      if (session.role !== 'admin') {
        const ownBranch = session.branchId
          ?? (inventoryRepo.getBranches().filter((b) => b.is_active).length <= 1 ? warehouse.branch_id : null);
        if (ownBranch !== warehouse.branch_id) {
          return sendJSON(res, 403, { error: 'هذا المستخدم غير مخصص لهذا الفرع' });
        }
      }
      requestSession = {
        ...requestSession,
        warehouseId,
        branchId: warehouse.branch_id,
      };
    }

    // Tables and workshop orders: run the same handler the host's own screen uses.
    const bridgeMatch = pathname.match(/^\/api\/ipc\/(tables|enterprise)\/([A-Za-z]+)$/);
    if (bridgeMatch && method === 'POST') {
      const channel = bridgeMatch[1] + ':' + bridgeMatch[2];
      const entry = getRegisteredHandler(channel);
      if (!entry || /^enterprise:(print|export)/.test(channel)) {
        return sendJSON(res, 404, { error: 'Route not found: ' + pathname });
      }
      const body = await parseBody(req);
      const args = Array.isArray(body.args) ? body.args : [];
      return await authService.runWithSession(requestSession, async () => {
        const action = getRateLimitedAction(channel, args);
        if (action) {
          const limit = await checkActionRateLimit('user:' + session.id, action);
          if (!limit.allowed) {
            res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
            return sendJSON(res, 429, { error: 'تم إيقاف هذه العملية مؤقتًا بسبب تكرار المحاولة.', retryAfterMs: limit.retryAfterMs });
          }
        }
        const event = { sender: { id: undefined } };
        const run = async () => {
          if (entry.schema && typeof entry.schema.validate === 'function') entry.schema.validate(args[0]);
          const result = await entry.handler(event, ...args);
          return sendJSON(res, 200, result === undefined ? null : result);
        };
        if (typeof entry.options?.authorize === 'function') {
          await entry.options.authorize(event, ...args);
          return run();
        }
        const channelPermission = getPermissionForChannel(channel, args);
        return authService.runWithPermission(channelPermission, async () => {
          authService.requirePermission(channelPermission);
          return run();
        });
      });
    }

    return await authService.runWithSession(requestSession, async () => {
    authService.setPermissionContext(permission);
    authService.requirePermission(permission);
    // -------------------------------------------------------------
    // Products & Inventory Catalog
    // -------------------------------------------------------------
    if (pathname === '/api/products' && method === 'GET') {
      if (!requestSession.warehouseId) {
        return sendJSON(res, 409, { error: 'يجب تخصيص مخزن هذا الفرع من صفحة إدارة الفروع قبل عرض الأصناف' });
      }
      const products = productsService.getAllProductsWithVariants().map((product) => ({
        ...product,
        variants: product.variants.map((variant) => ({
          ...variant,
          stock_quantity: inventoryRepo.getStockQuantity(requestSession.warehouseId, variant.id),
        })),
      }));
      return sendJSON(res, 200, products);
    }

    if (pathname.startsWith('/api/products/barcode/') && method === 'GET') {
      if (!requestSession.warehouseId) {
        return sendJSON(res, 409, { error: 'يجب تخصيص مخزن هذا الفرع قبل البيع' });
      }
      const barcode = decodeURIComponent(pathname.replace('/api/products/barcode/', ''));
      const product = productsService.getProductByBarcode(barcode);
      if (product) {
        product.stock_quantity = inventoryRepo.getStockQuantity(requestSession.warehouseId, product.id);
      }
      return sendJSON(res, 200, product);
    }

    if (pathname === '/api/categories' && method === 'GET') {
      const categories = getAllCategories();
      return sendJSON(res, 200, categories);
    }

    if (pathname === '/api/returns/find-sale/' && method === 'GET') {
      return sendJSON(res, 400, { error: 'رقم الفاتورة مطلوب' });
    }

    if (pathname.startsWith('/api/returns/find-sale/') && method === 'GET') {
      const saleId = Number(pathname.replace('/api/returns/find-sale/', ''));
      return sendJSON(res, 200, returnsService.findSale(saleId));
    }

    if (pathname === '/api/products/add' && method === 'POST') {
      if (!requestSession.warehouseId) {
        return sendJSON(res, 409, { error: 'عيّن مخزن هذا الجهاز قبل إضافة رصيد أصناف' });
      }
      const body = await parseBody(req);
      const result = productsService.addProductWithVariant(body);
      return sendJSON(res, 201, result);
    }

    if (pathname === '/api/products/add-variant' && method === 'POST') {
      if (!requestSession.warehouseId) {
        return sendJSON(res, 409, { error: 'عيّن مخزن هذا الجهاز قبل إضافة رصيد أصناف' });
      }
      const body = await parseBody(req);
      return sendJSON(res, 201, productsService.addVariantToProduct(body.productId, body.variant));
    }

    if (pathname === '/api/products/update' && method === 'POST') {
      const body = await parseBody(req);
      const result = productsService.updateProduct(body.productId, body.data);
      return sendJSON(res, 200, result);
    }

    if (pathname === '/api/products/update-variant' && method === 'POST') {
      if (!requestSession.warehouseId) {
        return sendJSON(res, 409, { error: 'عيّن مخزن هذا الجهاز قبل تعديل رصيد صنف' });
      }
      const body = await parseBody(req);
      return sendJSON(res, 200, productsService.updateVariant(body.variantId, body.data));
    }

    if (pathname === '/api/products/delete' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, productsService.deleteProduct(body.productId));
    }

    if (pathname === '/api/products/delete-variant' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, productsService.deleteVariant(body.variantId));
    }

    // -------------------------------------------------------------
    // Sales & Checkout
    // -------------------------------------------------------------
    if (pathname === '/api/sales/create' && method === 'POST') {
      if (!requestSession.warehouseId) {
        return sendJSON(res, 409, { error: 'عيّن مخزن هذا الجهاز قبل البيع' });
      }
      const body = await parseBody(req);
      body.idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'] || body.idempotencyKey;
      const result = salesService.createSale(body);
      return sendJSON(res, 201, result);
    }

    if (pathname === '/api/purchases/create' && method === 'POST') {
      if (!requestSession.warehouseId) {
        return sendJSON(res, 409, { error: 'عيّن مخزن هذا الجهاز قبل تسجيل فاتورة شراء' });
      }
      const body = await parseBody(req);
      body.warehouseId = requestSession.warehouseId;
      return sendJSON(res, 201, require('./purchases.service').createPurchase(body));
    }

    // Kitchen display / waiter terminals read and move orders held on the host.
    if (pathname === '/api/sales/kitchen-orders' && method === 'GET') {
      return sendJSON(res, 200, kitchenService.getKitchenOrders());
    }

    if (pathname === '/api/sales/kitchen-orders/status' && method === 'POST') {
      return sendJSON(res, 200, kitchenService.updateKitchenOrderStatus(await parseBody(req)));
    }

    if (pathname.startsWith('/api/sales/') && method === 'GET') {
      const saleId = parseInt(pathname.replace('/api/sales/', ''), 10);
      if (!Number.isSafeInteger(saleId) || saleId <= 0) {
        return sendJSON(res, 400, { error: 'رقم الفاتورة غير صالح' });
      }
      const sale = salesService.getSaleById(saleId);
      return sendJSON(res, 200, sale);
    }

    // -------------------------------------------------------------
    // Shifts & Drawer Management (X/Z Reports)
    // -------------------------------------------------------------
    if (pathname === '/api/shifts/current' && method === 'GET') {
      const shift = shiftsService.getCurrentShift();
      return sendJSON(res, 200, shift);
    }

    if (pathname === '/api/shifts/open' && method === 'POST') {
      const body = await parseBody(req);
      const result = shiftsService.openShift(body);
      return sendJSON(res, 201, result);
    }

    if (pathname === '/api/shifts/close' && method === 'POST') {
      const body = await parseBody(req);
      const result = shiftsService.closeShift(body);
      return sendJSON(res, 200, result);
    }

    if (pathname === '/api/shifts/expense' && method === 'POST') {
      const body = await parseBody(req);
      const result = shiftsService.addShiftExpense(body);
      return sendJSON(res, 201, result);
    }

    // -------------------------------------------------------------
    // Returns & Refunds
    // -------------------------------------------------------------
    if (pathname === '/api/returns/process' && method === 'POST') {
      const body = await parseBody(req);
      const result = returnsService.processReturn(body);
      return sendJSON(res, 201, result);
    }

    if (pathname === '/api/returns/recent' && method === 'GET') {
      const returns = returnsService.getRecentReturns();
      return sendJSON(res, 200, returns);
    }

    // -------------------------------------------------------------
    // Customers & Ledger
    // -------------------------------------------------------------
    if (pathname === '/api/customers' && method === 'GET') {
      const customers = customersService.getAllCustomersWithStats();
      return sendJSON(res, 200, customers);
    }

    // -------------------------------------------------------------
    // Branches & Warehouses
    // -------------------------------------------------------------
    if (pathname === '/api/inventory/branches' && method === 'GET') {
      return sendJSON(res, 200, inventoryService.getBranches());
    }

    if (pathname === '/api/inventory/branches' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 201, inventoryService.createBranch(body));
    }

    const branchMatch = pathname.match(/^\/api\/inventory\/branches\/(\d+)$/);
    if (branchMatch && method === 'PUT') {
      const body = await parseBody(req);
      return sendJSON(res, 200, inventoryService.updateBranch(Number(branchMatch[1]), body));
    }

    if (pathname === '/api/inventory/warehouses' && method === 'GET') {
      let branchId = query.branchId == null ? null : Number(query.branchId);
      if (query.branchId != null && (!Number.isSafeInteger(branchId) || branchId <= 0)) {
        return sendJSON(res, 400, { error: 'معرف الفرع غير صالح' });
      }
      if (requestSession.role !== 'admin') {
        const ownBranch = requestSession.branchId
          ?? (inventoryRepo.getBranches().filter((b) => b.is_active).length <= 1 ? null : -1);
        if (branchId != null && ownBranch != null && branchId !== ownBranch) {
          return sendJSON(res, 403, { error: 'لا يمكنك عرض مخازن فرع آخر' });
        }
        if (ownBranch === -1) {
          return sendJSON(res, 403, { error: 'المستخدم غير مخصص لفرع محدد' });
        }
        if (branchId == null && ownBranch != null) {
          branchId = ownBranch;
        }
      }
      return sendJSON(res, 200, inventoryService.getWarehouses(branchId));
    }

    if (pathname === '/api/inventory/warehouses' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 201, inventoryService.createWarehouse(body));
    }

    const warehouseMatch = pathname.match(/^\/api\/inventory\/warehouses\/(\d+)$/);
    if (warehouseMatch && method === 'PUT') {
      const body = await parseBody(req);
      return sendJSON(res, 200, inventoryService.updateWarehouse(Number(warehouseMatch[1]), body));
    }

    if (pathname === '/api/inventory/stock' && method === 'GET') {
      let warehouseId = query.warehouseId == null ? null : Number(query.warehouseId);
      if (query.warehouseId != null && (!Number.isSafeInteger(warehouseId) || warehouseId <= 0)) {
        return sendJSON(res, 400, { error: 'معرف المخزن غير صالح' });
      }
      if (requestSession.role !== 'admin') {
        if (warehouseId != null) {
          const targetWh = inventoryRepo.getWarehouses().find((item) => item.id === warehouseId && item.is_active && item.branch_active);
          const ownBranch = requestSession.branchId
            ?? (inventoryRepo.getBranches().filter((b) => b.is_active).length <= 1 ? targetWh?.branch_id : null);
          if (!targetWh || (ownBranch != null && targetWh.branch_id !== ownBranch)) {
            return sendJSON(res, 403, { error: 'لا يمكنك عرض مخزون فرع آخر' });
          }
        } else if (requestSession.warehouseId != null) {
          warehouseId = requestSession.warehouseId;
        }
      }
      return sendJSON(res, 200, inventoryService.getStock({
        warehouseId,
        lowStockOnly: query.lowStockOnly === 'true',
        search: query.search || '',
      }));
    }

    if (pathname === '/api/inventory/movements' && method === 'GET') {
      let warehouseId = query.warehouseId == null ? null : Number(query.warehouseId);
      if (query.warehouseId != null && (!Number.isSafeInteger(warehouseId) || warehouseId <= 0)) {
        return sendJSON(res, 400, { error: 'معرف المخزن غير صالح' });
      }
      if (requestSession.role !== 'admin') {
        if (warehouseId != null) {
          const targetWh = inventoryRepo.getWarehouses().find((item) => item.id === warehouseId && item.is_active && item.branch_active);
          const ownBranch = requestSession.branchId
            ?? (inventoryRepo.getBranches().filter((b) => b.is_active).length <= 1 ? targetWh?.branch_id : null);
          if (!targetWh || (ownBranch != null && targetWh.branch_id !== ownBranch)) {
            return sendJSON(res, 403, { error: 'لا يمكنك عرض حركات مخزون فرع آخر' });
          }
        } else if (requestSession.warehouseId != null) {
          warehouseId = requestSession.warehouseId;
        }
      }
      return sendJSON(res, 200, inventoryService.getMovementHistory({
        warehouseId,
        variantId: query.variantId == null ? null : Number(query.variantId),
        limit: query.limit == null ? undefined : Number(query.limit),
      }));
    }

    if (pathname === '/api/inventory/transfers' && method === 'GET') {
      return sendJSON(res, 200, inventoryService.getTransfers());
    }

    if (pathname === '/api/inventory/transfers' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 201, inventoryService.transferStock(body));
    }

    if (pathname === '/api/inventory/adjust' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, inventoryService.adjustStock(body));
    }

    if (pathname === '/api/inventory/reorder-level' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, inventoryService.setReorderLevel(body));
    }

    if (pathname === '/api/inventory/count' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 201, inventoryService.countStock(body));
    }

    if (pathname === '/api/appointments/resources' && method === 'GET') {
      return sendJSON(res, 200, appointmentsService.getResources({ activeOnly: query.activeOnly === 'true' }));
    }

    if (pathname === '/api/appointments/resources' && method === 'POST') {
      return sendJSON(res, 200, appointmentsService.saveResource(await parseBody(req)));
    }

    if (pathname === '/api/appointments/resources/delete' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, appointmentsService.removeResource(body.id));
    }

    const appointmentResourceMatch = pathname.match(/^\/api\/appointments\/resources\/(\d+)$/);
    if (appointmentResourceMatch && method === 'GET') {
      return sendJSON(res, 200, appointmentsService.getResource(Number(appointmentResourceMatch[1])));
    }

    if (pathname === '/api/appointments/services' && method === 'GET') {
      return sendJSON(res, 200, appointmentsService.getServices({ activeOnly: query.activeOnly === 'true' }));
    }

    if (pathname === '/api/appointments/services' && method === 'POST') {
      return sendJSON(res, 200, appointmentsService.saveService(await parseBody(req)));
    }

    if (pathname === '/api/appointments/holidays' && method === 'GET') {
      return sendJSON(res, 200, appointmentsService.getHolidays({
        fromDate: query.fromDate,
        toDate: query.toDate,
      }));
    }

    if (pathname === '/api/appointments/holidays' && method === 'POST') {
      return sendJSON(res, 201, appointmentsService.saveHoliday(await parseBody(req)));
    }

    if (pathname === '/api/appointments/holidays/delete' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, appointmentsService.removeHoliday(body.id));
    }

    if (pathname === '/api/appointments/holidays/conflicts' && method === 'POST') {
      return sendJSON(res, 200, appointmentsService.findHolidayConflicts(await parseBody(req)));
    }

    if (pathname === '/api/appointments/services/delete' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, appointmentsService.removeService(body.id));
    }

    if (pathname === '/api/appointments/list' && method === 'GET') {
      return sendJSON(res, 200, appointmentsService.getAppointments({
        from: query.from,
        to: query.to,
        status: query.status,
      }));
    }

    if (pathname === '/api/appointments/create' && method === 'POST') {
      return sendJSON(res, 201, appointmentsService.createAppointment(await parseBody(req)));
    }

    if (pathname === '/api/appointments/status' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, appointmentsService.updateAppointmentStatus(body.id, body.status));
    }

    if (pathname === '/api/appointments/reschedule' && method === 'POST') {
      const body = await parseBody(req);
      return sendJSON(res, 200, appointmentsService.rescheduleAppointment(body.id, body.data));
    }

    if (pathname === '/api/customers/add' && method === 'POST') {
      const body = await parseBody(req);
      const result = customersService.addCustomer(body);
      return sendJSON(res, 201, result);
    }

    if (pathname === '/api/customers/payment' && method === 'POST') {
      const body = await parseBody(req);
      const result = customersService.recordCustomerPayment(body);
      return sendJSON(res, 201, result);
    }

    // -------------------------------------------------------------
    // Reports & Analytics
    // -------------------------------------------------------------
    if (pathname === '/api/reports' && method === 'GET') {
      const period = query.period || 'today';
      const report = reportsService.getFullReport(period);
      return sendJSON(res, 200, report);
    }

    // -------------------------------------------------------------
    // Notifications
    // -------------------------------------------------------------
    if (pathname === '/api/notifications' && method === 'GET') {
      const notifications = notificationsService.getAll();
      return sendJSON(res, 200, notifications);
    }

    // Fallback 404
    return sendJSON(res, 404, { error: 'Route not found: ' + pathname });
    });
  } catch (err) {
    logError('LANServerAPI', err);
    // Business/validation messages are meant for the cashier; raw SQLite errors
    // (table and column names) stay in the log.
    if (String(err?.code || '').startsWith('SQLITE_')) {
      return sendJSON(res, 500, { error: 'حدث خطأ غير متوقع في الخادم' });
    }
    const statusCode = err.statusCode || 400;
    return sendJSON(res, statusCode, { error: err.message || 'Internal Server Error', code: err.code });
  }
}

/**
 * Start the LAN API on HTTPS only. HTTP is intentionally not exposed.
 */
function startServer(port = 5000) {
  const numericPort = Number(port);
  const securePort = numericPort + 443;
  if (!Number.isInteger(numericPort) || numericPort < 1 || securePort > 65535) {
    return Promise.resolve({
      success: false,
      message: 'رقم المنفذ غير صالح (يجب أن يكون رقماً صحيحاً بين 1 و 65535)',
    });
  }

  if (httpsServer) {
    return Promise.resolve({
      success: true,
      alreadyRunning: true,
      port: serverPort,
      httpsPort,
      hostname: os.hostname(),
      ips: getLocalIpAddresses(),
      certificatePath,
      certificateFingerprint,
    });
  }

  serverPort = numericPort;
  httpsPort = securePort;

  return (async () => {
    let sslCreds;
    try {
      const { getOrCreateCert } = require('../security/sslCert');
      sslCreds = getOrCreateCert();
    } catch (err) {
      logError('LANServerSSL', err);
      throw new Error('فشل تحميل شهادة SSL: ' + err.message);
    }

    httpsServer = https.createServer(
      { key: sslCreds.key, cert: sslCreds.cert },
      handleApiRequest,
    );
    // Align server idle keep-alive window with client pooling (keepAliveMsecs = 30s)
    httpsServer.keepAliveTimeout = 60_000;
    httpsServer.headersTimeout = 61_000;
    const server = httpsServer;

    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          server.on('error', onRuntimeError);
          resolve();
        };
        const onRuntimeError = (err) => {
          logError('LANServerRuntime', err);
          if (httpsServer === server) httpsServer = null;
          serverStartTime = null;
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(httpsPort, '0.0.0.0');
      });
    } catch (err) {
      logError('LANServerStart_HTTPS', err);
      httpsServer = null;
      throw err;
    }

    serverStartTime = Date.now();
    certificatePath = sslCreds.certPath;
    certificateFingerprint = sslCreds.fingerprint256;
    startDiscoveryBeacon(httpsPort, certificateFingerprint);
    lanEventBroadcaster.attach(httpsServer, '/ws', {
      authenticate: (req) => authenticateRequest(req),
    });
    logInfo(`[LAN HTTPS] ✅ :${httpsPort} — ready (TLS)`);
    return {
      success: true,
      port: numericPort,
      httpsPort,
      hostname: os.hostname(),
      ips: getLocalIpAddresses(),
      certificatePath,
      certificateFingerprint,
    };
  })();
}

/**
 * Stop the LAN HTTPS server.
 */
function stopServer() {
  stopDiscoveryBeacon();
  lanEventBroadcaster.close();
  const server = httpsServer;
  httpsServer = null;
  serverStartTime = null;
  if (!server) return Promise.resolve({ success: true, notRunning: true });

  return new Promise((resolve, reject) => {
    server.closeIdleConnections?.();
    server.close((err) => {
      if (err) {
        logError('LANServerStop', err);
        reject(err);
        return;
      }
      resolve({ success: true });
    });
  });
}

/**
 * Automatically open or check Windows Firewall for LAN server port
 */
function openWindowsFirewallPort(port = 5000) {
  // تحقق دفاعي على مستوى الخدمة لمنع حقن الأوامر عبر المنفذ
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
    return Promise.resolve({
      success: false,
      message: 'رقم المنفذ غير صالح (يجب أن يكون رقماً صحيحاً بين 1 و 65535)',
    });
  }

  const securePort = numericPort + 443;
  if (securePort > 65535) {
    return Promise.resolve({
      success: false,
      message: 'منفذ HTTPS الناتج غير صالح',
    });
  }

  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      return resolve({
        success: true,
        message: 'فتح جدار الحماية التلقائي مخصص لنظام Windows فقط',
      });
    }

    const ruleName = 'Kashiear POS Local Server HTTPS';
    const checkCmd = `netsh advfirewall firewall show rule name="${ruleName}"`;

    exec(checkCmd, (_checkErr, checkStdout) => {
      // If rule already exists and is enabled
      if (checkStdout && checkStdout.includes(ruleName)) {
        return resolve({
          success: true,
          alreadyConfigured: true,
          message: 'قاعدة المنفذ مضافة ومفعلة بالفعل في جدار حماية Windows.',
        });
      }

      // Try adding rule directly
      const addCmd = `netsh advfirewall firewall add rule name="${ruleName}" dir=in action=allow protocol=TCP localport=${securePort} profile=private,domain`;
      exec(addCmd, (err, _stdout, stderr) => {
        if (!err && (!stderr || !stderr.includes('elevation'))) {
          return resolve({
            success: true,
            message: `تم فتح منفذ HTTPS ${securePort} للشبكات الخاصة بنجاح.`,
          });
        }

        // If requires elevation, invoke PowerShell with RunAs (shows UAC prompt)
        const elevatedCmd = `powershell -Command "Start-Process netsh -ArgumentList 'advfirewall firewall add rule name=\\"${ruleName}\\" dir=in action=allow protocol=TCP localport=${securePort} profile=private,domain' -Verb RunAs -Wait"`;
        exec(elevatedCmd, (elevatedErr) => {
          if (elevatedErr) {
            resolve({
              success: false,
              message: 'تعذر الحصول على صلاحية المسؤول لإضافة قاعدة جدار الحماية: ' + elevatedErr.message,
            });
          } else {
            resolve({
              success: true,
              message: `تم فتح منفذ HTTPS ${securePort} للشبكات الخاصة بنجاح!`,
            });
          }
        });
      });
    });
  });
}

/**
 * Get Server Health and Status
 */
function getStatus() {
  return {
    isRunning: httpsServer !== null,
    port:      serverPort,
    httpsPort,
    certificatePath,
    certificateFingerprint,
    hostname:  os.hostname(),
    localIps:  getLocalIpAddresses(),
    uptime:    serverStartTime ? Math.floor((Date.now() - serverStartTime) / 1000) : 0,
    totalRequests: requestCount,
    ws:        lanEventBroadcaster.getStatus(),
  };
}

/**
 * Broadcast an instant typed real-time event to all connected terminals
 *
 * @param {string} type Event name (e.g. 'INVENTORY_MUTATED', 'SALE_COMPLETED', 'SHIFT_MUTATED')
 * @param {Object} [data] Event payload
 */
function broadcastEvent(type, data = {}) {
  return lanEventBroadcaster.broadcast(type, data);
}

module.exports = {
  startServer,
  stopServer,
  getStatus,
  getLocalIpAddresses,
  handleApiRequest,
  openWindowsFirewallPort,
  discoverLanServers,
  broadcastEvent,
  lanEventBroadcaster,
};
