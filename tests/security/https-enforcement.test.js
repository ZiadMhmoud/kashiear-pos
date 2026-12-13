const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { applySecurityHeaders } = require('../../electron/security/securityHeaders');
const { applyCorsPolicy } = require('../../electron/security/corsPolicy');
const { createLoadBalancerServer } = require('../../load-balancer');
const { createCentralHttpServer, isHttpsRequest, handleRequest } = require('../../central-server');
const centralTracking = require('../../electron/services/centralTracking.service');

function fakeRes() {
  const headers = {};
  return {
    headers,
    getHeader: (name) => headers[name],
    setHeader: (name, value) => { headers[name] = value; },
    writeHead() {},
    end() {},
  };
}

describe('HTTPS enforcement & HSTS hardening', () => {
  test('applySecurityHeaders sets HSTS only on HTTPS responses', () => {
    const httpRes = fakeRes();
    applySecurityHeaders(httpRes, { isHttps: false });
    expect(httpRes.headers['Strict-Transport-Security']).toBeUndefined();

    const httpsRes = fakeRes();
    applySecurityHeaders(httpsRes, { isHttps: true });
    expect(httpsRes.headers['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains');
  });

  test('applyCorsPolicy propagates HSTS when request arrives over TLS or trusted HTTPS proxy', () => {
    const tlsRes = fakeRes();
    applyCorsPolicy({ headers: {}, method: 'GET', socket: { encrypted: true } }, tlsRes);
    expect(tlsRes.headers['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains');

    const proxiedRes = fakeRes();
    applyCorsPolicy({
      headers: { 'x-forwarded-proto': 'https' },
      method: 'GET',
      socket: { remoteAddress: '127.0.0.1' },
    }, proxiedRes);
    expect(proxiedRes.headers['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains');

    const spoofedRes = fakeRes();
    applyCorsPolicy({
      headers: { 'x-forwarded-proto': 'https' },
      method: 'GET',
      socket: { remoteAddress: '203.0.113.10' },
    }, spoofedRes);
    expect(spoofedRes.headers['Strict-Transport-Security']).toBeUndefined();
  });

  test('load-balancer refuses non-loopback plain HTTP in production and rejects mismatched TLS env', () => {
    expect(() => createLoadBalancerServer({
      NODE_ENV: 'production',
      LB_BIND_HOST: '0.0.0.0',
    })).toThrow(/HTTPS/i);

    expect(() => createLoadBalancerServer({
      NODE_ENV: 'production',
      LB_SSL_CERT: 'certs/server.cert',
    })).toThrow(/LB_SSL_CERT/i);

    const localLb = createLoadBalancerServer({
      NODE_ENV: 'production',
      LB_BIND_HOST: '127.0.0.1',
    });
    expect(localLb.protocol).toBe('http');
    expect(localLb.bindHost).toBe('127.0.0.1');
    localLb.server.close();
  });

  test('central-server refuses non-loopback plain HTTP in production and trusts x-forwarded-proto only from loopback', () => {
    expect(() => createCentralHttpServer({
      NODE_ENV: 'production',
      CENTRAL_BIND_HOST: '0.0.0.0',
    })).toThrow(/HTTPS/i);

    expect(isHttpsRequest({ socket: { encrypted: true }, headers: {} })).toBe(true);
    expect(isHttpsRequest({
      socket: { encrypted: false, remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-proto': 'https' },
    })).toBe(true);
    expect(isHttpsRequest({
      socket: { encrypted: false, remoteAddress: '203.0.113.10' },
      headers: { 'x-forwarded-proto': 'https' },
    })).toBe(false);
  });

  test('nginx.conf enables TLS on 443 and redirects HTTP port 80 to HTTPS', () => {
    const nginxConf = fs.readFileSync(path.join(__dirname, '../../nginx.conf'), 'utf8');
    expect(nginxConf).toMatch(/listen\s+80;[\s\S]*return\s+301\s+https:\/\/\$host\$request_uri;/);
    expect(nginxConf).toMatch(/listen\s+443\s+ssl;/);
    expect(nginxConf).toMatch(/ssl_protocols\s+TLSv1\.2\s+TLSv1\.3;/);
    expect(nginxConf).not.toMatch(/^\s*listen\s+8080;/m);
  });

  test('central-server rejects plain HTTP with 426 and security headers when CENTRAL_REQUIRE_HTTPS=true in production', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevRequireHttps = process.env.CENTRAL_REQUIRE_HTTPS;
    process.env.NODE_ENV = 'production';
    process.env.CENTRAL_REQUIRE_HTTPS = 'true';

    try {
      const req = {
        url: '/api/health',
        method: 'GET',
        headers: {},
        socket: { encrypted: false, remoteAddress: '203.0.113.10' },
      };
      const res = new EventEmitter();
      res.headers = {};
      res.statusCode = null;
      res.body = '';
      res.setHeader = (name, value) => { res.headers[name] = value; };
      res.getHeader = (name) => res.headers[name];
      res.writeHead = (code, hdrs = {}) => {
        res.statusCode = code;
        Object.assign(res.headers, hdrs);
      };
      res.end = (chunk) => {
        if (chunk) res.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      };

      await handleRequest(req, res);
      expect(res.statusCode).toBe(426);
      expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(res.headers['X-Frame-Options']).toBe('DENY');
      expect(res.headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
      expect(res.headers['X-Permitted-Cross-Domain-Policies']).toBe('none');
      expect(JSON.parse(res.body).error).toMatch(/HTTPS/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevRequireHttps === undefined) delete process.env.CENTRAL_REQUIRE_HTTPS;
      else process.env.CENTRAL_REQUIRE_HTTPS = prevRequireHttps;
    }
  });

  test('central tracking routes apply transport-aware headers before their public handler', async () => {
    const handler = jest.spyOn(centralTracking, 'handleCentralTrackingRequest')
      .mockImplementation(async () => true);
    const makeResponse = () => {
      const res = new EventEmitter();
      res.headers = {};
      res.setHeader = (name, value) => { res.headers[name] = value; };
      res.getHeader = (name) => res.headers[name];
      res.writeHead = (code, headers = {}) => {
        res.statusCode = code;
        Object.assign(res.headers, headers);
      };
      res.end = () => {};
      return res;
    };

    try {
      const spoofedRes = makeResponse();
      await handleRequest({
        url: '/t/public-token',
        method: 'GET',
        headers: { 'x-forwarded-proto': 'https' },
        socket: { encrypted: false, remoteAddress: '203.0.113.10' },
      }, spoofedRes);
      expect(spoofedRes.headers['Strict-Transport-Security']).toBeUndefined();
      expect(spoofedRes.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(spoofedRes.headers['Cache-Control']).toBe('no-store');

      const proxiedRes = makeResponse();
      await handleRequest({
        url: '/t/public-token',
        method: 'GET',
        headers: { 'x-forwarded-proto': 'https' },
        socket: { encrypted: false, remoteAddress: '127.0.0.1' },
      }, proxiedRes);
      expect(proxiedRes.headers['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains');
    } finally {
      handler.mockRestore();
    }
  });

  test('applySecurityHeaders delivers full Helmet header suite on HTTPS', () => {
    const httpsRes = fakeRes();
    applySecurityHeaders(httpsRes, { isHttps: true });
    expect(httpsRes.headers['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains');
    expect(httpsRes.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(httpsRes.headers['X-Frame-Options']).toBe('DENY');
    expect(httpsRes.headers['Content-Security-Policy']).toBe("default-src 'none';frame-ancestors 'none'");
    expect(httpsRes.headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(httpsRes.headers['Cross-Origin-Resource-Policy']).toBe('same-origin');
    expect(httpsRes.headers['Origin-Agent-Cluster']).toBe('?1');
    expect(httpsRes.headers['Referrer-Policy']).toBe('no-referrer');
    expect(httpsRes.headers['X-DNS-Prefetch-Control']).toBe('off');
    expect(httpsRes.headers['X-Download-Options']).toBe('noopen');
    expect(httpsRes.headers['X-Permitted-Cross-Domain-Policies']).toBe('none');
    expect(httpsRes.headers['X-XSS-Protection']).toBe('0');
    expect(httpsRes.headers['Cache-Control']).toBe('no-store');
  });
});
