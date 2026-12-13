const {
  generateCsrfToken,
  verifyCsrfToken,
  isOriginTrusted,
  validateRequestOrigin,
  verifyCsrfRequest,
  csrfProtection,
  csrfTokenHandler,
} = require('../../electron/security/csrfProtection');

describe('Anti-CSRF Protection Module', () => {
  describe('Token Generation and Verification', () => {
    test('generates valid cryptographic CSRF tokens', () => {
      const token = generateCsrfToken();
      expect(typeof token).toBe('string');
      expect(token.split('.').length).toBe(4);

      const verification = verifyCsrfToken(token);
      expect(verification.valid).toBe(true);
    });

    test('generates unique tokens on consecutive calls', () => {
      const token1 = generateCsrfToken();
      const token2 = generateCsrfToken();
      expect(token1).not.toBe(token2);
    });

    test('verifies tokens bound to specific session or user ID', () => {
      const userId = 'user-42';
      const token = generateCsrfToken(userId);

      // Verifying with correct binding succeeds
      const checkValid = verifyCsrfToken(token, userId);
      expect(checkValid.valid).toBe(true);

      // Verifying with incorrect binding fails
      const checkInvalid = verifyCsrfToken(token, 'user-99');
      expect(checkInvalid.valid).toBe(false);
      expect(checkInvalid.reason).toBe('binding_mismatch');
    });

    test('rejects tampered tokens', () => {
      const token = generateCsrfToken();
      const parts = token.split('.');

      // Alter signature
      const tamperedSig = `${parts[0]}.${parts[1]}.${parts[2]}.deadbeefdeadbeef`;
      expect(verifyCsrfToken(tamperedSig).valid).toBe(false);
      expect(verifyCsrfToken(tamperedSig).reason).toBe('invalid_signature');

      // Alter timestamp
      const tamperedTime = `${parts[0]}.100000.${parts[2]}.${parts[3]}`;
      expect(verifyCsrfToken(tamperedTime).valid).toBe(false);

      // Alter payload salt
      const tamperedSalt = `fakesalt.${parts[1]}.${parts[2]}.${parts[3]}`;
      expect(verifyCsrfToken(tamperedSalt).valid).toBe(false);
    });

    test('rejects expired tokens', () => {
      const token = generateCsrfToken();
      const check = verifyCsrfToken(token, null, { maxAgeMs: -1 });
      expect(check.valid).toBe(false);
      expect(check.reason).toBe('token_expired');
    });

    test('rejects malformed or empty tokens gracefully without throwing', () => {
      expect(verifyCsrfToken(null).valid).toBe(false);
      expect(verifyCsrfToken('').valid).toBe(false);
      expect(verifyCsrfToken(12345).valid).toBe(false);
      expect(verifyCsrfToken('invalid.token').valid).toBe(false);
      expect(verifyCsrfToken('a.b.c.d.e').valid).toBe(false);
    });
  });

  describe('Origin and Referer Validation', () => {
    test('trusts allowed Vite dev origins and rejects null origin', () => {
      expect(isOriginTrusted('null')).toBe(false);
      expect(isOriginTrusted('NULL')).toBe(false);
      expect(isOriginTrusted('http://localhost:5173')).toBe(true);
    });

    test('trusts same-origin matching Host header', () => {
      const req = { headers: { host: '192.168.1.100:5000' } };
      expect(isOriginTrusted('http://192.168.1.100:5000', req)).toBe(true);
      expect(isOriginTrusted('https://192.168.1.100:5000', req)).toBe(true);
    });

    test('rejects untrusted third-party origins', () => {
      expect(isOriginTrusted('https://attacker-site.com')).toBe(false);
      expect(isOriginTrusted('http://evil.com')).toBe(false);
      expect(isOriginTrusted('http://phishing.local')).toBe(false);
    });

    test('validates Origin header on request', () => {
      expect(validateRequestOrigin({ headers: { origin: 'http://localhost:5173' } })).toBe(true);
      expect(validateRequestOrigin({ headers: { origin: 'https://evil.org' } })).toBe(false);
    });

    test('validates Referer header when Origin is absent', () => {
      expect(validateRequestOrigin({ headers: { referer: 'http://localhost:5173/dashboard' } })).toBe(true);
      expect(validateRequestOrigin({ headers: { referer: 'https://evil.org/attack.html' } })).toBe(false);
    });

    test('rejects requests with Sec-Fetch-Site: cross-site', () => {
      expect(validateRequestOrigin({ headers: { 'sec-fetch-site': 'cross-site' } })).toBe(false);
    });

    test('rejects sandboxed cross-site Origin: null when Sec-Fetch-Site is cross-site', () => {
      expect(validateRequestOrigin({ headers: { origin: 'null', 'sec-fetch-site': 'cross-site' } })).toBe(false);
    });
  });

  describe('verifyCsrfRequest Function', () => {
    test('allows safe HTTP methods (GET, HEAD, OPTIONS) without token', () => {
      expect(verifyCsrfRequest({ method: 'GET', headers: {} }).valid).toBe(true);
      expect(verifyCsrfRequest({ method: 'HEAD', headers: {} }).valid).toBe(true);
      expect(verifyCsrfRequest({ method: 'OPTIONS', headers: {} }).valid).toBe(true);
    });

    test('rejects state-changing requests from untrusted origins immediately', () => {
      const req = {
        method: 'POST',
        headers: { origin: 'https://evil.com' },
      };
      const result = verifyCsrfRequest(req);
      expect(result.valid).toBe(false);
      expect(result.code).toBe('CSRF_ORIGIN_INVALID');
    });

    test('allows POST request with valid X-CSRF-Token header', () => {
      const token = generateCsrfToken();
      const req = {
        method: 'POST',
        headers: {
          origin: 'http://localhost:5173',
          'x-csrf-token': token,
        },
      };
      const result = verifyCsrfRequest(req);
      expect(result.valid).toBe(true);
      expect(result.tokenValidated).toBe(true);
    });

    test('allows POST request with valid CSRF-Token in body (_csrf)', () => {
      const token = generateCsrfToken();
      const req = {
        method: 'POST',
        headers: { origin: 'http://localhost:5173' },
        body: { _csrf: token, data: 'test' },
      };
      const result = verifyCsrfRequest(req);
      expect(result.valid).toBe(true);
      expect(result.tokenValidated).toBe(true);
    });

    test('rejects POST request with invalid CSRF token', () => {
      const req = {
        method: 'POST',
        headers: {
          origin: 'http://localhost:5173',
          'x-csrf-token': 'invalid.token.structure.hmac',
        },
      };
      const result = verifyCsrfRequest(req);
      expect(result.valid).toBe(false);
      expect(result.code).toBe('CSRF_TOKEN_INVALID');
    });

    test('rejects simple cross-origin form request lacking token and custom headers', () => {
      const req = {
        method: 'POST',
        headers: {}, // No token, no authorization, no x-requested-with
      };
      const result = verifyCsrfRequest(req);
      expect(result.valid).toBe(false);
      expect(result.code).toBe('CSRF_TOKEN_REQUIRED');
    });

    test('allows programmatic API request with Authorization: Bearer from trusted environment', () => {
      const req = {
        method: 'POST',
        headers: {
          authorization: 'Bearer jwt-token-abc',
          origin: 'http://localhost:5173',
        },
      };
      const result = verifyCsrfRequest(req);
      expect(result.valid).toBe(true);
      expect(result.headerValidated).toBe(true);
    });

    test('rejects empty Bearer header and enforces CSRF token in strict mode', () => {
      expect(verifyCsrfRequest({
        method: 'POST',
        headers: { authorization: 'Bearer   ', origin: 'http://localhost:5173' },
      }).valid).toBe(false);

      expect(verifyCsrfRequest({
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest', origin: 'http://localhost:5173' },
      }, { strict: true }).valid).toBe(false);
    });
  });

  describe('csrfProtection Express Middleware', () => {
    let mockReq;
    let mockRes;
    let next;

    beforeEach(() => {
      mockReq = {
        method: 'GET',
        headers: {},
        path: '/api/sales',
      };
      mockRes = {
        statusCode: 200,
        headers: {},
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(data) {
          this.jsonData = data;
          return this;
        },
        setHeader(name, val) {
          this.headers[name] = val;
        },
      };
      next = jest.fn();
    });

    test('attaches req.csrfToken helper and passes GET requests', () => {
      const middleware = csrfProtection();
      middleware(mockReq, mockRes, next);

      expect(typeof mockReq.csrfToken).toBe('function');
      expect(next).toHaveBeenCalledTimes(1);
    });

    test('exempts defined exemptPaths such as /system/health', () => {
      mockReq.method = 'POST';
      mockReq.path = '/api/system/health';
      const middleware = csrfProtection({ exemptPaths: ['/api/system/health'] });
      middleware(mockReq, mockRes, next);

      expect(next).toHaveBeenCalledTimes(1);
    });

    test('blocks malicious cross-origin POST with HTTP 403', () => {
      mockReq.method = 'POST';
      mockReq.headers = { origin: 'https://evil-hacker.com' };

      const middleware = csrfProtection();
      middleware(mockReq, mockRes, next);

      expect(next).not.toHaveBeenCalled();
      expect(mockRes.statusCode).toBe(403);
      expect(mockRes.jsonData.code).toBe('CSRF_ORIGIN_INVALID');
    });

    test('passes POST request with valid CSRF token in header', () => {
      const token = generateCsrfToken();
      mockReq.method = 'POST';
      mockReq.headers = {
        origin: 'http://localhost:5173',
        'x-csrf-token': token,
      };

      const middleware = csrfProtection();
      middleware(mockReq, mockRes, next);

      expect(next).toHaveBeenCalledTimes(1);
    });
  });

  describe('csrfTokenHandler', () => {
    test('returns new token and sets security headers and cookie', () => {
      const req = { user: { id: 10 } };
      let responseData = null;
      const res = {
        headers: {},
        setHeader(name, val) {
          this.headers[name] = val;
        },
        getHeader(name) {
          return this.headers[name];
        },
        json(data) {
          responseData = data;
        },
      };

      csrfTokenHandler(req, res);

      expect(responseData).toHaveProperty('csrfToken');
      expect(typeof responseData.csrfToken).toBe('string');
      expect(res.headers['X-CSRF-Token']).toBe(responseData.csrfToken);
      expect(res.headers['Set-Cookie']).toContain('XSRF-TOKEN=');
      expect(res.headers['Set-Cookie']).toContain('SameSite=Strict');

      const httpsReq = { user: { id: 10 }, secure: true };
      const httpsRes = {
        headers: {},
        setHeader(name, val) { this.headers[name] = val; },
        getHeader(name) { return this.headers[name]; },
        json() {},
      };
      csrfTokenHandler(httpsReq, httpsRes);
      expect(httpsRes.headers['Set-Cookie']).toContain('SameSite=Strict');
      expect(httpsRes.headers['Set-Cookie']).toContain('Secure');
    });
  });
});
