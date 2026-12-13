const {
  z,
  parseWithZod,
  validateExpress,
  validateCentralEnv,
  loginBodySchema,
  centralUserCreateSchema,
  saleCreateBodySchema,
  productCreateBodySchema,
  shiftListQuerySchema,
  returnProcessBodySchema,
  purchaseCreateBodySchema,
  subscriptionCreateBodySchema,
  commissionRuleCreateBodySchema,
  centralBranchCreateSchema,
  centralSyncDeviceCreateSchema,
  centralSettingsBodySchema,
  centralWebhookCreateSchema,
  centralKitchenStatusSchema,
  idParamSchema,
} = require('../../electron/validators/zod');

describe('backend Zod validation layer', () => {
  test('parseWithZod returns parsed data and throws 400 VALIDATION_ERROR on failure', () => {
    expect(parseWithZod(idParamSchema, { id: '42' })).toEqual({ id: 42 });

    let caught = null;
    try {
      parseWithZod(idParamSchema, { id: 'abc' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught.statusCode).toBe(400);
    expect(caught.code).toBe('VALIDATION_ERROR');
    expect(caught.issues).toHaveLength(1);
  });

  test('validateExpress coerces params/query/body and calls next, or responds 400', () => {
    const mw = validateExpress({
      params: idParamSchema,
      query: shiftListQuerySchema,
      body: z.object({ amount: z.coerce.number().positive() }),
    });

    const reqOk = {
      params: { id: '15' },
      query: { limit: '20', status: 'open' },
      body: { amount: '12.5' },
    };
    const resOk = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const nextOk = jest.fn();

    mw(reqOk, resOk, nextOk);
    expect(nextOk).toHaveBeenCalledTimes(1);
    expect(reqOk.params.id).toBe(15);
    expect(reqOk.query.limit).toBe(20);
    expect(reqOk.body.amount).toBe(12.5);
    expect(resOk.status).not.toHaveBeenCalled();

    const reqBad = {
      params: { id: '0' },
      query: {},
      body: { amount: 10 },
    };
    const resBad = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const nextBad = jest.fn();

    mw(reqBad, resBad, nextBad);
    expect(nextBad).not.toHaveBeenCalled();
    expect(resBad.status).toHaveBeenCalledWith(400);
    expect(resBad.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'VALIDATION_ERROR',
      details: expect.any(Array),
    }));
  });

  test('validates auth, sales, products, returns, purchases, subscriptions, and commissions schemas', () => {
    expect(() => parseWithZod(loginBodySchema, { username: ' ', password: '123' })).toThrow('اسم المستخدم');
    expect(parseWithZod(centralUserCreateSchema, { username: 'ali', password: 'secret1' })).toMatchObject({
      username: 'ali',
      role: 'cashier',
    });

    expect(() => parseWithZod(saleCreateBodySchema, {
      items: [{ variantId: 1, quantity: 1 }],
      paymentMethod: 'credit',
    })).toThrow('الآجل');

    const parsedSale = parseWithZod(saleCreateBodySchema, {
      items: [{ variantId: 1, quantity: '2', unitPrice: '50' }],
      paymentMethod: 'cash',
      extraTag: 'vip',
    });
    expect(parsedSale).toMatchObject({
      paymentMethod: 'cash',
      extraTag: 'vip',
      items: [{ variantId: 1, quantity: 2 }],
    });
    expect(parsedSale.items[0]).not.toHaveProperty('unitPrice');

    expect(() => parseWithZod(productCreateBodySchema, { name: 'شاي', sellingPrice: -5 })).toThrow();
    expect(() => parseWithZod(returnProcessBodySchema, { saleId: 1, variantId: 2, quantity: 1.1234 })).toThrow('3 أرقام');
    expect(() => parseWithZod(purchaseCreateBodySchema, { supplierId: 1, items: [] })).toThrow();
    expect(() => parseWithZod(subscriptionCreateBodySchema, { customer_id: 1 })).toThrow();
    expect(() => parseWithZod(commissionRuleCreateBodySchema, {
      title: 'حافز',
      target_type: 'user',
      calculation_type: 'percentage',
      rate_value: 0,
    })).toThrow();
  });

  test('validates central server and environment schemas', () => {
    expect(validateCentralEnv({ PORT: '5000', BULLMQ_ENABLED: 'true', SYNC_RATE_LIMIT_MAX: '30' })).toMatchObject({
      PORT: 5000,
      BULLMQ_ENABLED: 'true',
      SYNC_RATE_LIMIT_MAX: 30,
    });
    expect(() => validateCentralEnv({ PORT: '99999' })).toThrow('PORT');

    expect(parseWithZod(centralBranchCreateSchema, { name: '  فرع المعادي  ' }).name).toBe('فرع المعادي');
    expect(() => parseWithZod(centralSyncDeviceCreateSchema, { branch_id: 0, name: 'POS-1' })).toThrow();
    expect(() => parseWithZod(centralSettingsBodySchema, {})).toThrow();
    expect(() => parseWithZod(centralWebhookCreateSchema, { name: 'Hook', url: 'not-a-url', events: ['sale.created'] })).toThrow();
    expect(() => parseWithZod(centralKitchenStatusSchema, { status: 'ready' })).toThrow();
    expect(parseWithZod(centralKitchenStatusSchema, { saleId: '10', status: 'preparing' })).toEqual({
      saleId: 10,
      status: 'preparing',
    });
  });
});
