const fs = require('node:fs');
const path = require('node:path');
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
const { handleRequest, authenticate, parseCookies } = require('../../central-server');

function makeReq({ url, method = 'GET', headers = {}, body = null, encrypted = false, remoteAddress = '127.0.0.1' }) {
  const req = new EventEmitter();
  req.url = url;
  req.method = method;
  req.headers = { host: 'localhost:5000', ...headers };
  req.socket = { encrypted, remoteAddress };

  process.nextTick(() => {
    if (body !== null && body !== undefined) {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      req.emit('data', Buffer.from(text, 'utf8'));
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
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
  };
  res.end = (chunk) => {
    if (chunk) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    res.writableEnded = true;
    res.emit('finish');
  };
  res.text = () => Buffer.concat(res.chunks).toString('utf8');
  res.json = () => JSON.parse(res.text());
  return res;
}

describe('Mobile PWA XSS & HttpOnly cookie session hardening', () => {
  const passwordHash = bcrypt.hashSync('StrongPass!2026', 10);

  beforeEach(() => {
    jest.clearAllMocks();
    dbPool.queryRead.mockResolvedValue({
      rows: [{ id: 7, username: 'admin', password_hash: passwordHash, role: 'admin', branch_id: null, is_active: true }],
    });
  });

  test('public/mobile.html removes localStorage tokens, innerHTML sinks, and inline event handlers', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/mobile.html'), 'utf8');
    expect(html).not.toMatch(/localStorage/i);
    expect(html).not.toMatch(/\.innerHTML\s*=/);
    expect(html).not.toMatch(/\sonclick=/i);
    expect(html).toContain('<style nonce="__CSP_NONCE__">');
    expect(html).toContain('<script nonce="__CSP_NONCE__">');
  });

  test('GET /mobile injects per-request nonce and sets strict nonced CSP without unsafe-inline', async () => {
    const req1 = makeReq({ url: '/mobile', method: 'GET' });
    const res1 = makeRes();
    await handleRequest(req1, res1);

    expect(res1.statusCode).toBe(200);
    expect(res1.getHeader('X-Frame-Options')).toBe('DENY');
    expect(res1.getHeader('X-Content-Type-Options')).toBe('nosniff');
    expect(res1.getHeader('Cache-Control')).toBe('no-store');
    const csp1 = res1.getHeader('Content-Security-Policy');
    expect(csp1).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'/);
    expect(csp1).not.toContain("'unsafe-inline'");
    expect(res1.text()).not.toContain('__CSP_NONCE__');

    const req2 = makeReq({ url: '/mobile', method: 'GET' });
    const res2 = makeRes();
    await handleRequest(req2, res2);
    expect(res2.getHeader('Content-Security-Policy')).not.toBe(csp1);
  });

  test('browser login sets HttpOnly SameSite=Strict cookie without exposing token in JSON, and logout revokes it', async () => {
    const csrfReq = makeReq({ url: '/api/auth/csrf-token', method: 'GET' });
    const csrfRes = makeRes();
    await handleRequest(csrfReq, csrfRes);
    const { csrfToken } = csrfRes.json();
    expect(csrfToken).toBeTruthy();

    // Missing CSRF token for browser login must be blocked
    const blockedLogin = makeReq({
      url: '/api/auth/login',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { username: 'admin', password: 'StrongPass!2026', useCookie: true },
    });
    const blockedRes = makeRes();
    await handleRequest(blockedLogin, blockedRes);
    expect(blockedRes.statusCode).toBe(403);

    // Valid browser login over HTTPS issues HttpOnly; Secure; SameSite=Strict cookie
    const loginReq = makeReq({
      url: '/api/auth/login',
      method: 'POST',
      encrypted: true,
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': csrfToken,
      },
      body: { username: 'admin', password: 'StrongPass!2026', useCookie: true },
    });
    const loginRes = makeRes();
    await handleRequest(loginReq, loginRes);

    expect(loginRes.statusCode).toBe(200);
    const loginJson = loginRes.json();
    expect(loginJson.cookieAuth).toBe(true);
    expect(loginJson.token).toBeUndefined();
    expect(loginJson.csrfToken).toBeTruthy();

    const setCookies = [].concat(loginRes.getHeader('Set-Cookie') || []);
    const sessionCookie = setCookies.find((c) => c.startsWith('fox_session='));
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Strict');
    expect(sessionCookie).toContain('Secure');

    const cookiePair = sessionCookie.split(';')[0];
    expect(parseCookies({ headers: { cookie: cookiePair } }).fox_session).toBeTruthy();
    const sessionUser = authenticate({ headers: { cookie: cookiePair } });
    expect(sessionUser).toMatchObject({ id: 7, username: 'admin', role: 'admin' });

    // Cookie-authenticated state change cannot bypass HMAC CSRF token using X-Requested-With
    const bypassLogoutReq = makeReq({
      url: '/api/auth/logout',
      method: 'POST',
      encrypted: true,
      headers: {
        cookie: cookiePair,
        'x-requested-with': 'XMLHttpRequest',
      },
      body: {},
    });
    const bypassLogoutRes = makeRes();
    await handleRequest(bypassLogoutReq, bypassLogoutRes);
    expect(bypassLogoutRes.statusCode).toBe(403);
    expect(bypassLogoutRes.json().code).toBe('CSRF_TOKEN_REQUIRED');

    // Logout revokes token jti and clears cookie
    const logoutReq = makeReq({
      url: '/api/auth/logout',
      method: 'POST',
      encrypted: true,
      headers: {
        cookie: cookiePair,
        'x-csrf-token': loginJson.csrfToken,
      },
      body: {},
    });
    const logoutRes = makeRes();
    await handleRequest(logoutReq, logoutRes);
    expect(logoutRes.statusCode).toBe(200);
    const clearedCookie = [].concat(logoutRes.getHeader('Set-Cookie') || []).find((c) => c.startsWith('fox_session='));
    expect(clearedCookie).toContain('Max-Age=0');
    expect(authenticate({ headers: { cookie: cookiePair } })).toBeNull();
  });

  test('desktop centralClient login still receives Bearer token in JSON response', async () => {
    const loginReq = makeReq({
      url: '/api/auth/login',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'XMLHttpRequest',
      },
      body: { username: 'admin', password: 'StrongPass!2026' },
    });
    const loginRes = makeRes();
    await handleRequest(loginReq, loginRes);
    expect(loginRes.statusCode).toBe(200);
    const data = loginRes.json();
    expect(typeof data.token).toBe('string');
    expect(data.user.username).toBe('admin');
  });
});
