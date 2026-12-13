const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');

describe('Auth Hardening (Report Item #1)', () => {
  test('central-server rejects stale pwv after password change, locks out 5 bad logins, and honors DB revocations', async () => {
    jest.resetModules();
    const passHash1 = bcrypt.hashSync('FirstPass!2026', 10);
    const passHash2 = bcrypt.hashSync('SecondPass!2026', 10);
    let currentHash = passHash1;
    const dbRevoked = new Set();

    jest.doMock('../../electron/database/dbPool', () => ({
      writePool: { query: jest.fn(async () => ({ rows: [] })), connect: jest.fn() },
      readPool: { query: jest.fn(async () => ({ rows: [] })) },
      queryWrite: jest.fn(async (sql, params = []) => {
        if (String(sql).includes('INSERT INTO central_revoked_tokens') && params[0]) {
          dbRevoked.add(params[0]);
        }
        return { rows: [] };
      }),
      queryRead: jest.fn(async (sql, params = []) => {
        const q = String(sql);
        if (q.includes('FROM central_revoked_tokens')) {
          return dbRevoked.has(params[0]) ? { rows: [{ jti: params[0] }] } : { rows: [] };
        }
        if (q.includes('FROM users')) {
          return {
            rows: [{
              id: 21,
              username: 'AdminUser',
              password_hash: currentHash,
              role: 'admin',
              branch_id: null,
              is_active: true,
            }],
          };
        }
        return { rows: [] };
      }),
      checkHealth: jest.fn().mockResolvedValue({ primary: { status: 'OK' }, replica: { status: 'OK' } }),
      ensureDatabaseReady: jest.fn(),
    }));

    const { handleRequest } = require('../../central-server');

    const callServer = ({ url, method = 'GET', headers = {}, body = null, remoteAddress = '127.0.0.1' }) => new Promise((resolve) => {
      const req = new EventEmitter();
      req.url = url;
      req.method = method;
      req.headers = { host: 'localhost:5000', ...headers };
      req.socket = { encrypted: true, remoteAddress };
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
      res.removeHeader = () => {};
      res.writeHead = (code, hdrs = {}) => {
        res.statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
      };
      res.end = (chunk) => {
        if (chunk) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
        res.writableEnded = true;
        resolve({ statusCode: res.statusCode, headers: res.headers, json: () => JSON.parse(Buffer.concat(res.chunks).toString('utf8')) });
      };
      process.nextTick(() => {
        if (body !== null) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
        req.emit('end');
      });
      handleRequest(req, res);
    });

    const csrfRes = await callServer({ url: '/api/auth/csrf-token' });
    const { csrfToken } = csrfRes.json();

    // Case-insensitive username login
    const loginRes = await callServer({
      url: '/api/auth/login',
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: { username: 'adminuser', password: 'FirstPass!2026' },
    });
    expect(loginRes.statusCode).toBe(200);
    const { token } = loginRes.json();
    expect(token).toBeTruthy();

    const meOk = await callServer({
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(meOk.statusCode).toBe(200);

    // Changing password_hash in DB invalidates existing central JWT immediately (pwv mismatch)
    currentHash = passHash2;
    const meStale = await callServer({
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(meStale.statusCode).toBe(401);

    // Re-login with new password and verify logout persists jti revocation
    currentHash = passHash2;
    const loginRes2 = await callServer({
      url: '/api/auth/login',
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: { username: 'AdminUser', password: 'SecondPass!2026' },
    });
    const token2 = loginRes2.json().token;
    const logoutRes = await callServer({
      url: '/api/auth/logout',
      method: 'POST',
      headers: { authorization: `Bearer ${token2}` },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(dbRevoked.size).toBe(1);

    const meAfterLogout = await callServer({
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token2}` },
    });
    expect(meAfterLogout.statusCode).toBe(401);

    // 5 bad login attempts across rotating IPs still trigger 429 per-account lockout
    for (let i = 0; i < 4; i += 1) {
      const badRes = await callServer({
        url: '/api/auth/login',
        method: 'POST',
        remoteAddress: `10.0.0.${i + 10}`,
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
        body: { username: 'lockout-victim', password: 'WrongPassword!' },
      });
      expect(badRes.statusCode).toBe(401);
    }
    const lockedRes = await callServer({
      url: '/api/auth/login',
      method: 'POST',
      remoteAddress: '10.0.0.99',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: { username: 'lockout-victim', password: 'WrongPassword!' },
    });
    expect(lockedRes.statusCode).toBe(429);
    expect(Number(lockedRes.headers['Retry-After'])).toBeGreaterThan(0);
  });

  test('sessionService.invalidateUser revokes active session and clears device lock immediately', () => {
    jest.resetModules();
    process.env.SESSION_SECRET = 'auth-hardening-test-secret';
    jest.doMock('../../electron/database/db', () => ({
      db: {
        prepare: jest.fn(() => ({ run: jest.fn(), get: jest.fn(() => null) })),
      },
      dbPath: ':memory:',
    }));

    const sessionService = require('../../electron/services/session.service');
    const token = sessionService.generateToken({ id: 55, username: 'c1', role: 'cashier' });
    sessionService.bindUser(55, token, 'device:term-1');
    expect(() => sessionService.assertUserFree(55, 'device:term-2')).toThrow();

    sessionService.invalidateUser(55);
    expect(() => sessionService.verifyToken(token)).toThrow('TokenRevoked');
    expect(() => sessionService.assertUserFree(55, 'device:term-2')).not.toThrow();
    delete process.env.SESSION_SECRET;
  });

  test('authService locks out brute-force admin recovery attempts after 5 failures', () => {
    jest.resetModules();
    const fs = require('node:fs');
    const path = require('node:path');
    const Database = require('better-sqlite3');
    const mockDb = new Database(':memory:');
    mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf8'));
    jest.doMock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));
    const { runAllMigrations } = require('../../electron/database/migrations');
    runAllMigrations?.(mockDb);

    const authService = require('../../electron/services/auth.service');
    authService._resetMemoryForTesting();
    authService.resetLoginAttempts();

    const { recoveryKey } = authService.createInitialAdmin({
      username: 'owner',
      password: 'OwnerPass!2026',
    });
    expect(recoveryKey).toMatch(/^REC-/);

    for (let i = 0; i < 4; i += 1) {
      expect(() => authService.resetAdminPasswordWithRecoveryKey({
        recoveryKey: 'REC-0000-0000-0000',
        newPassword: 'NewOwnerPass!2026',
      })).toThrow('مفتاح الاسترداد غير صحيح');
    }
    expect(() => authService.resetAdminPasswordWithRecoveryKey({
      recoveryKey: 'REC-0000-0000-0000',
      newPassword: 'NewOwnerPass!2026',
    })).toThrow('تم قفل الحساب مؤقتًا');

    // Recovery stays locked even with the right key until lockout expires or is reset
    expect(() => authService.resetAdminPasswordWithRecoveryKey({
      recoveryKey,
      newPassword: 'NewOwnerPass!2026',
    })).toThrow('تم قفل استرداد الحساب مؤقتًا');

    mockDb.close();
  });
});
