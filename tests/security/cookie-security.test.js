const { EventEmitter } = require('node:events');
const previousJwtSecret = process.env.JWT_SECRET;
const previousNodeEnv = process.env.NODE_ENV;
process.env.JWT_SECRET = 'cookie-security-test-secret-with-sufficient-length';
const {
  isHttpsRequest,
  serializeCookie,
  setSecureCookie,
  clearSecureCookie,
  parseCookies,
} = require('../../electron/security/cookiePolicy');

jest.mock('../../electron/database/dbPool', () => ({
  writePool: { query: jest.fn(), connect: jest.fn() },
  readPool: { query: jest.fn() },
  queryWrite: jest.fn(),
  queryRead: jest.fn(),
  checkHealth: jest.fn().mockResolvedValue({ primary: { status: 'OK' }, replica: { status: 'OK' } }),
  ensureDatabaseReady: jest.fn(),
  closePools: jest.fn(),
}));

const { handleRequest, authenticate } = require('../../central-server');

afterAll(() => {
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
});

function makeRes() {
  const res = new EventEmitter();
  res.headers = {};
  res.statusCode = 200;
  res.chunks = [];
  res.setHeader = (name, value) => {
    const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name.toLowerCase()) || name;
    res.headers[key] = value;
  };
  res.getHeader = (name) => {
    const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? res.headers[key] : undefined;
  };
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
  };
  res.end = (chunk) => {
    if (chunk) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    res.emit('finish');
  };
  res.json = () => JSON.parse(Buffer.concat(res.chunks).toString('utf8'));
  return res;
}

describe('Comprehensive Cookie Security (SameSite, Secure, HttpOnly, Injection Guards)', () => {
  const prevEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = prevEnv;
  });

  test('serializeCookie enforces HttpOnly, SameSite=Strict, Path=/ by default and adds Secure on HTTPS or production', () => {
    process.env.NODE_ENV = 'development';
    const httpCookie = serializeCookie('fox_session', 'abc123', { req: { socket: { encrypted: false } } });
    expect(httpCookie).toContain('Path=/');
    expect(httpCookie).toContain('HttpOnly');
    expect(httpCookie).toContain('SameSite=Strict');
    expect(httpCookie).not.toContain('Secure');

    const httpsCookie = serializeCookie('fox_session', 'abc123', { req: { socket: { encrypted: true } } });
    expect(httpsCookie).toContain('HttpOnly');
    expect(httpsCookie).toContain('SameSite=Strict');
    expect(httpsCookie).toContain('Secure');

    process.env.NODE_ENV = 'production';
    const prodCookie = serializeCookie('fox_session', 'abc123', { req: { socket: { encrypted: false } } });
    expect(prodCookie).toContain('Secure');
    expect(prodCookie).toContain('SameSite=Strict');
  });

  test('rejects SameSite=None without Secure and blocks invalid names or control-char injection', () => {
    process.env.NODE_ENV = 'development';
    expect(() => serializeCookie('bad', 'val', { sameSite: 'None', secure: false })).toThrow(/SameSite=None/);
    expect(() => serializeCookie('bad;name', 'val')).toThrow(/Invalid cookie name/);
    expect(() => serializeCookie('__proto__', 'val')).toThrow(/Invalid cookie name/);
    expect(() => serializeCookie('ok', "val\r\nSet-Cookie: evil=1")).toThrow(/control characters/);
    expect(() => serializeCookie('ok', 'val', { path: '/; evil' })).toThrow(/Invalid characters/);
  });

  test('clearSecureCookie sets Max-Age=0, Expires in past, and retains HttpOnly + SameSite=Strict + Secure', () => {
    const res = makeRes();
    const httpsReq = { socket: { encrypted: true } };
    setSecureCookie(res, httpsReq, 'fox_session', 'tok', { priority: 'High', maxAge: 3600 });
    clearSecureCookie(res, httpsReq, 'fox_session');

    const list = res.getHeader('Set-Cookie');
    expect(Array.isArray(list)).toBe(true);
    expect(list[0]).toContain('Priority=High');
    expect(list[1]).toContain('fox_session=;');
    expect(list[1]).toContain('Max-Age=0');
    expect(list[1]).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    expect(list[1]).toContain('HttpOnly');
    expect(list[1]).toContain('SameSite=Strict');
    expect(list[1]).toContain('Secure');
  });

  test('parseCookies prevents prototype pollution, control-char injection, and duplicate shadowing', () => {
    const parsed = parseCookies({
      headers: {
        cookie: '__proto__=polluted; constructor=bad; fox_session=first; fox_session=shadowed; bad=x%0Ay',
      },
    });
    expect(Object.getPrototypeOf(parsed)).toBeNull();
    expect(parsed.__proto__).toBeUndefined();
    expect(parsed.constructor).toBeUndefined();
    expect(parsed.fox_session).toBe('first');
    expect(parsed.bad).toBeUndefined();
  });

  test('isHttpsRequest trusts X-Forwarded-Proto=https only from loopback reverse proxies', () => {
    expect(isHttpsRequest({ socket: { encrypted: true, remoteAddress: '203.0.113.5' }, headers: {} })).toBe(true);
    expect(isHttpsRequest({ socket: { encrypted: false, remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-proto': 'https' } })).toBe(true);
    expect(isHttpsRequest({ socket: { encrypted: false, remoteAddress: '203.0.113.5' }, headers: { 'x-forwarded-proto': 'https' } })).toBe(false);
  });

  test('central-server rejects session cookies over plain HTTP in production', async () => {
    const jwt = require('jsonwebtoken');
    const token = jwt.sign({ id: 1, username: 'admin', role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS256' });

    process.env.NODE_ENV = 'production';
    expect(authenticate({ headers: { cookie: `fox_session=${token}` }, socket: { encrypted: false, remoteAddress: '127.0.0.1' } })).toBeNull();
    expect(authenticate({ headers: { cookie: `fox_session=${token}` }, socket: { encrypted: true, remoteAddress: '127.0.0.1' } })).toMatchObject({ id: 1 });
  });

  test('central-server /api/auth/csrf-token issues SameSite=Strict and Secure cookies over HTTPS', async () => {
    const req = new EventEmitter();
    req.url = '/api/auth/csrf-token';
    req.method = 'GET';
    req.headers = { host: 'localhost:5000' };
    req.socket = { encrypted: true, remoteAddress: '127.0.0.1' };
    process.nextTick(() => req.emit('end'));

    const res = makeRes();
    await handleRequest(req, res);
    expect(res.statusCode).toBe(200);
    const cookieHeader = res.getHeader('Set-Cookie');
    expect(cookieHeader).toContain('XSRF-TOKEN=');
    expect(cookieHeader).toContain('SameSite=Strict');
    expect(cookieHeader).toContain('Secure');
  });
});
