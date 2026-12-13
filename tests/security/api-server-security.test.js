const http = require('node:http');
const app = require('../../api-server');

describe('api-server.js Production & JWT Security Tests', () => {
  let server;
  let baseUrl;

  beforeAll((done) => {
    // Start on ephemeral port for testing
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      done();
    });
  });

  afterAll(async () => {
    try {
      const resilienceService = require('../../electron/services/resilience.service');
      await resilienceService.shutdownSystemBackbone();
    } catch { /* ignore shutdown error */ }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('rejects unauthenticated GET to / with 401 Unauthorized', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('رمز الدخول');
  });

  it('rejects unauthenticated GET to /api with 401 Unauthorized', async () => {
    const res = await fetch(`${baseUrl}/api`);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('رمز الدخول');
  });

  it('rejects unauthenticated GET to /api/system/health with 401 Unauthorized', async () => {
    const res = await fetch(`${baseUrl}/api/system/health`);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('رمز الدخول');
  });

  it('allows GET to /api/csrf-token without Bearer token and includes Helmet security headers', async () => {
    const res = await fetch(`${baseUrl}/api/csrf-token`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty('csrfToken');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none';frame-ancestors 'none'");
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('origin-agent-cluster')).toBe('?1');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-dns-prefetch-control')).toBe('off');
    expect(res.headers.get('x-download-options')).toBe('noopen');
    expect(res.headers.get('x-permitted-cross-domain-policies')).toBe('none');
    expect(res.headers.get('x-xss-protection')).toBe('0');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });

  it('strictly validates Bearer token on protected routes', async () => {
    const res = await fetch(`${baseUrl}/api/reports`, {
      headers: {
        Authorization: 'Bearer invalid-token-xyz',
      },
    });
    expect(res.status).toBe(401);
  });

  it('rejects form-urlencoded and non-JSON mutating requests with 415', async () => {
    const csrfRes = await fetch(`${baseUrl}/api/csrf-token`);
    const { csrfToken } = await csrfRes.json();

    const formRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-CSRF-Token': csrfToken,
      },
      body: 'username=admin&password=123',
    });
    expect(formRes.status).toBe(415);
  });

  it('enforces strict CSRF token on non-Bearer POST requests (rejects X-Requested-With bypass)', async () => {
    const bypassRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ username: 'admin', password: '123' }),
    });
    expect(bypassRes.status).toBe(403);
    const body = await bypassRes.json();
    expect(body.code).toBe('CSRF_TOKEN_REQUIRED');
  });

  it('exits with status 1 and blocks port binding when executed directly in NODE_ENV=production', () => {
    const { spawnSync } = require('node:child_process');
    const result = spawnSync(process.execPath, ['api-server.js'], {
      env: { ...process.env, NODE_ENV: 'production' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[SECURITY ERROR]');
    expect(result.stderr).toContain('Port 5000/5001 is closed in production');
  });
});
