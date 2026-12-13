const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');

jest.mock('../../electron/database/dbPool', () => ({
  writePool: { query: jest.fn(), connect: jest.fn() },
  readPool: { query: jest.fn() },
  queryWrite: jest.fn(),
  queryRead: jest.fn(),
  checkHealth: jest.fn().mockResolvedValue({ primary: { status: 'OK' }, replica: { status: 'OK' } }),
  ensureDatabaseReady: jest.fn(),
}));

const dbPool = require('../../electron/database/dbPool');
const { handleRequest } = require('../../central-server');

function makeReq({ url, method = 'GET', headers = {}, body = null }) {
  const req = new EventEmitter();
  req.url = url;
  req.method = method;
  req.headers = { host: 'localhost:5000', ...headers };
  req.socket = { encrypted: true, remoteAddress: '127.0.0.1' };
  process.nextTick(() => {
    if (body !== null && body !== undefined) {
      req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8'));
    }
    req.emit('end');
  });
  return req;
}

function makeRes() {
  const res = new EventEmitter();
  res.headers = {};
  res.statusCode = 200;
  res.chunks = [];
  res.writableEnded = false;
  res.destroyed = false;
  res.setHeader = (name, value) => {
    const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name.toLowerCase()) || name;
    res.headers[key] = value;
  };
  res.getHeader = (name) => {
    const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? res.headers[key] : undefined;
  };
  res.removeHeader = (name) => {
    const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key) delete res.headers[key];
  };
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
  };
  res.end = (chunk) => {
    if (chunk) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    res.writableEnded = true;
    res.emit('finish');
  };
  res.json = () => JSON.parse(Buffer.concat(res.chunks).toString('utf8'));
  return res;
}

describe('Broken Access Control & IDOR Hardening (Phase 2-4)', () => {
  const cashierPasswordHash = bcrypt.hashSync('CashierPass!2026', 10);
  let cashierBranch1Token;

  beforeEach(async () => {
    jest.clearAllMocks();
    dbPool.queryRead.mockImplementation(async (sql) => {
      const q = String(sql);
      if (q.includes('FROM users')) {
        return {
          rows: [{
            id: 11,
            username: 'cashier1',
            password_hash: cashierPasswordHash,
            role: 'cashier',
            branch_id: 1,
            is_active: true,
          }],
        };
      }
      return { rows: [] };
    });
    dbPool.writePool.query.mockImplementation(async (sql, params = []) => {
      const q = String(sql);
      if (q.includes('CREATE TABLE') || q.includes('ALTER TABLE') || q.includes('CREATE INDEX')) {
        return { rows: [] };
      }
      if (q.includes('FROM warehouses WHERE id = $1')) {
        const id = Number(params[0]);
        if (id === 22) return { rows: [{ id: 22, branch_id: 2 }] };
        if (id === 11) return { rows: [{ id: 11, branch_id: 1 }] };
        return { rows: [] };
      }
      return { rows: [] };
    });

    const csrfRes = makeRes();
    await handleRequest(makeReq({ url: '/api/auth/csrf-token', method: 'GET' }), csrfRes);
    const { csrfToken } = csrfRes.json();

    const loginRes = makeRes();
    await handleRequest(makeReq({
      url: '/api/auth/login',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': csrfToken,
      },
      body: { username: 'cashier1', password: 'CashierPass!2026' },
    }), loginRes);
    cashierBranch1Token = loginRes.json().token;
    expect(cashierBranch1Token).toBeTruthy();
  });

  test('blocks non-admin cashier from POST /api/products/add and /add-variant with 403', async () => {
    const res1 = makeRes();
    await handleRequest(makeReq({
      url: '/api/products/add',
      method: 'POST',
      headers: { authorization: `Bearer ${cashierBranch1Token}` },
      body: { name: 'Hack Product', sellingPrice: 10 },
    }), res1);
    expect(res1.statusCode).toBe(403);
    expect(res1.json().error).toContain('صلاحية المدير');

    const res2 = makeRes();
    await handleRequest(makeReq({
      url: '/api/products/add-variant',
      method: 'POST',
      headers: { authorization: `Bearer ${cashierBranch1Token}` },
      body: { productId: 1, variant: { sellingPrice: 10 } },
    }), res2);
    expect(res2.statusCode).toBe(403);
    expect(res2.json().error).toContain('صلاحية المدير');
  });

  test('blocks cross-branch warehouse IDOR via x-branch-warehouse-id and ?branchId', async () => {
    const prodRes = makeRes();
    await handleRequest(makeReq({
      url: '/api/products',
      method: 'GET',
      headers: {
        authorization: `Bearer ${cashierBranch1Token}`,
        'x-branch-warehouse-id': '22',
      },
    }), prodRes);
    expect(prodRes.statusCode).toBe(403);
    expect(prodRes.json().error).toContain('لا يتبع فرع حسابك');

    const shiftRes = makeRes();
    await handleRequest(makeReq({
      url: '/api/shifts/current',
      method: 'GET',
      headers: {
        authorization: `Bearer ${cashierBranch1Token}`,
        'x-branch-warehouse-id': '22',
      },
    }), shiftRes);
    expect(shiftRes.statusCode).toBe(403);
    expect(shiftRes.json().error).toContain('لا يتبع فرع حسابك');

    const whRes = makeRes();
    await handleRequest(makeReq({
      url: '/api/inventory/warehouses?branchId=2',
      method: 'GET',
      headers: { authorization: `Bearer ${cashierBranch1Token}` },
    }), whRes);
    expect(whRes.statusCode).toBe(403);
    expect(whRes.json().error).toContain('فرع آخر');

    const badWhRes = makeRes();
    await handleRequest(makeReq({
      url: '/api/products',
      method: 'GET',
      headers: {
        authorization: `Bearer ${cashierBranch1Token}`,
        'x-branch-warehouse-id': 'invalid',
      },
    }), badWhRes);
    expect(badWhRes.statusCode).toBe(400);
  });

  test('routes/purchases.js invokes purchasesService.recordSupplierPayment', () => {
    jest.isolateModules(() => {
      const mockRecordSupplierPayment = jest.fn(() => ({ paymentId: 91 }));
      jest.doMock('../../electron/services/purchases.service', () => ({
        getAllPurchases: jest.fn(() => []),
        createPurchase: jest.fn(() => ({})),
        recordSupplierPayment: mockRecordSupplierPayment,
      }));
      const purchasesRouter = require('../../routes/purchases');
      const paymentLayer = purchasesRouter.stack.find((l) => l.route?.path === '/purchases/payment');
      const handlers = paymentLayer.route.stack.map((s) => s.handle);
      const req = { body: { supplierId: 3, amount: 250, paymentMethod: 'cash' }, query: {}, params: {} };
      const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
      const next = jest.fn();
      handlers[0](req, res, () => handlers[1](req, res, next));
      expect(next).not.toHaveBeenCalled();
      expect(mockRecordSupplierPayment).toHaveBeenCalledWith(expect.objectContaining({ supplierId: 3, amount: 250 }));
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, paymentId: 91 }));
    });
  });

  test('local sales, returns, and customers services block cross-branch IDOR', () => {
    jest.isolateModules(() => {
      jest.doMock('../../electron/services/auth.service', () => ({
        requireAuth: () => ({ id: 5, role: 'cashier', branchId: 1 }),
        requireAdmin: () => { throw new Error('denied'); },
        getCurrentSession: () => ({ id: 5, role: 'cashier', branchId: 1 }),
        hasGrantedPermission: () => true,
      }));
      jest.doMock('../../electron/repositories/sales.repository', () => ({
        getById: jest.fn(() => ({ id: 88, branch_id: 2, warehouse_id: 20, items: [] })),
        getStatsByCustomer: jest.fn(() => []),
      }));
      jest.doMock('../../electron/repositories/shifts.repository', () => ({
        getCurrentOpenShift: jest.fn(() => ({ id: 4, branch_id: 1, warehouse_id: 10, status: 'open' })),
      }));
      jest.doMock('../../electron/repositories/returns.repository', () => ({
        getReturnedQuantity: jest.fn(() => 0),
        getReturnedRefundAmount: jest.fn(() => 0),
      }));
      jest.doMock('../../electron/repositories/customers.repository', () => ({
        getById: jest.fn(() => ({ id: 9, name: 'عميل' })),
        getBalance: jest.fn(() => 100),
        getPayments: jest.fn(() => []),
        getCreditSales: jest.fn(() => [{ id: 1, branch_id: 1 }, { id: 2, branch_id: 2 }]),
        getRecentSales: jest.fn(() => [{ id: 1, branch_id: 1 }, { id: 2, branch_id: 2 }]),
      }));

      const salesSvc = require('../../electron/services/sales.service');
      const returnsSvc = require('../../electron/services/returns.service');
      const customersSvc = require('../../electron/services/customers.service');

      expect(() => salesSvc.getSaleById(88)).toThrow('فرعاً آخر');
      expect(() => returnsSvc.findSale(88)).toThrow('فرعاً آخر');
      expect(() => returnsSvc.processReturn({ saleId: 88, variantId: 1, quantity: 1 })).toThrow('فرعاً آخر');

      expect(customersSvc.getCustomerRecentSales(9)).toEqual([{ id: 1, branch_id: 1 }]);
      expect(customersSvc.getCustomerLedger(9).sales).toEqual([{ id: 1, branch_id: 1 }]);
    });
  });
});
