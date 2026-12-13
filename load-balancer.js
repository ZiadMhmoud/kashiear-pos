/**
 * FOX.CLOUD POS - High-Availability Reverse Proxy & Load Balancer
 * Built with native Node.js HTTP proxying (Zero external dependencies)
 * Supports Round-Robin, Automatic Health-Checking, and Instant Failover
 */

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
require('dotenv').config();
const { applyCorsPolicy } = require('./electron/security/corsPolicy');

const LB_PORT = Number(process.env.LB_PORT) || 8080;
const LB_BIND_HOST = process.env.LB_BIND_HOST || '127.0.0.1';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host || '').trim().toLowerCase());
}

// Upstream Backend Nodes
const UPSTREAM_NODES = [
  { id: 'api-node-1', host: '127.0.0.1', port: 5000, isHealthy: true, latencyMs: 0, failuresCount: 0, activeRequests: 0 },
  { id: 'api-node-2', host: '127.0.0.1', port: 5001, isHealthy: true, latencyMs: 0, failuresCount: 0, activeRequests: 0 },
];

let roundRobinIndex = 0;
let totalRequestsRouted = 0;

// Health Check Runner
async function checkNodeHealth(node) {
  const start = Date.now();
  return new Promise((resolve) => {
    const req = http.get(`http://${node.host}:${node.port}/api/health`, { timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode === 200) {
          node.isHealthy = true;
          node.failuresCount = 0;
          node.latencyMs = Date.now() - start;
          resolve(true);
        } else {
          node.isHealthy = false;
          node.failuresCount++;
          resolve(false);
        }
      });
    });

    req.on('error', () => {
      node.isHealthy = false;
      node.failuresCount++;
      node.latencyMs = null;
      resolve(false);
    });

    req.on('timeout', () => {
      req.destroy();
      node.isHealthy = false;
      node.failuresCount++;
      node.latencyMs = null;
      resolve(false);
    });
  });
}

// Select next healthy node using Round-Robin
function getNextHealthyNode() {
  const healthyNodes = UPSTREAM_NODES.filter((n) => n.isHealthy);
  if (healthyNodes.length === 0) return null;
  const node = healthyNodes[roundRobinIndex % healthyNodes.length];
  roundRobinIndex++;
  return node;
}

// Proxy Request to Target Node
function proxyRequest(req, res, targetNode, retryCount = 0, { isHttps = false } = {}) {
  targetNode.activeRequests++;
  totalRequestsRouted++;

  const peerAddr = req.socket?.remoteAddress || '';
  const fromTrustedLoopback = isLoopbackHost(peerAddr);
  const incomingForwardedFor = fromTrustedLoopback ? String(req.headers['x-forwarded-for'] || '').trim() : '';
  const incomingProto = fromTrustedLoopback ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() : '';
  const forwardedProto = isHttps ? 'https' : (incomingProto === 'https' ? 'https' : 'http');

  const options = {
    hostname: targetNode.host,
    port: targetNode.port,
    path: req.url,
    method: req.method,
    headers: {
      ...req.headers,
      'x-forwarded-for': incomingForwardedFor || peerAddr,
      'x-forwarded-proto': forwardedProto,
      'x-load-balancer': 'FOX.CLOUD-Native-LB',
    },
    timeout: 10000,
  };

  const proxy = http.request(options, (upstreamRes) => {
    targetNode.activeRequests--;
    res.writeHead(upstreamRes.statusCode, {
      ...upstreamRes.headers,
      'X-Routed-To-Node': targetNode.id,
      'X-Routed-To-Port': String(targetNode.port),
    });
    upstreamRes.pipe(res);
  });

  proxy.on('error', (err) => {
    targetNode.activeRequests--;
    targetNode.isHealthy = false;
    console.warn(`⚠️ [LB Warning]: Node ${targetNode.id} failed (${err.message})`);

    // Instant Failover — ONLY for idempotent requests (GET/HEAD/OPTIONS).
    // Writes (POST/PUT/PATCH/DELETE) are never re-sent: the first node may have
    // already committed them (duplicate sale/payment), and the body stream is consumed.
    const isIdempotent = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (isIdempotent && retryCount < UPSTREAM_NODES.length) {
      const nextNode = getNextHealthyNode();
      if (nextNode && nextNode.id !== targetNode.id) {
        console.log(`🔄 [LB Failover]: Retrying ${req.method} via ${nextNode.id}...`);
        return proxyRequest(req, res, nextNode, retryCount + 1, { isHttps });
      }
    }

    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        error: isIdempotent
          ? 'تعذر الاتصال بأي من خوادم الـ API المركزية'
          : 'انقطع الاتصال أثناء عملية كتابة — لم تتم إعادة المحاولة تلقائياً لتجنب التكرار. تحقق من نتيجة العملية قبل إعادتها.',
        retried: false,
        details: err.message,
      }));
    }
  });

  req.pipe(proxy);
}

// Load Balancer Server
const {
  checkRateLimit,
  getClientIp,
  tryAcquireRequestSlot,
} = require('./electron/services/rateLimiter');

function createLoadBalancerRequestHandler({ isHttps = false } = {}) {
  return async (req, res) => {
    if (!applyCorsPolicy(req, res)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'هذا المصدر غير مسموح له بالاتصال بالخادم' }));
    }
    if (req.method === 'OPTIONS') {
      return;
    }

    if (isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const clientIp = getClientIp(req, { trustProxy: true });
    if (!await checkRateLimit(`load-balancer:${clientIp}`)) {
      res.writeHead(429, {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': '60'
      });
      return res.end(JSON.stringify({
        error: 'تم تجاوز الحد الأقصى للطلبات (Rate Limit Exceeded). يرجى المحاولة بعد قليل.',
        retryAfterMs: 60000,
      }));
    }

    const releaseSlot = tryAcquireRequestSlot();
    if (!releaseSlot) {
      res.writeHead(503, {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': '1',
      });
      return res.end(JSON.stringify({ error: 'الخادم مشغول حاليًا، يرجى المحاولة بعد لحظات' }));
    }
    res.once('finish', releaseSlot);
    res.once('close', releaseSlot);

    const parsed = url.parse(req.url, true);

    // Status & Telemetry Endpoint
    if (parsed.pathname === '/lb/status' || parsed.pathname === '/lb') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
      });
      return res.end(JSON.stringify({
        status: 'ONLINE',
        service: 'FOX.CLOUD Master Load Balancer',
        port: LB_PORT,
        protocol: isHttps ? 'https' : 'http',
        totalRequestsRouted,
        nodes: UPSTREAM_NODES.map((n) => ({
          id: n.id,
          target: `http://${n.host}:${n.port}`,
          status: n.isHealthy ? 'HEALTHY' : 'DOWN',
          latencyMs: n.latencyMs,
          activeRequests: n.activeRequests,
          failuresCount: n.failuresCount,
        })),
      }, null, 2));
    }

    // Route API Requests
    const targetNode = getNextHealthyNode();
    if (!targetNode) {
      res.writeHead(503, {
        'Content-Type': 'application/json; charset=utf-8',
      });
      return res.end(JSON.stringify({
        error: 'جميع خوادم الـ API المركزية غير متاحة حالياً',
        allNodesDown: true,
      }));
    }

    proxyRequest(req, res, targetNode, 0, { isHttps });
  };
}

function createLoadBalancerServer(env = process.env) {
  const certPath = String(env.LB_SSL_CERT || env.CENTRAL_SSL_CERT || '').trim();
  const keyPath = String(env.LB_SSL_KEY || env.CENTRAL_SSL_KEY || '').trim();
  const bindHost = String(env.LB_BIND_HOST || LB_BIND_HOST).trim();

  if (Boolean(certPath) !== Boolean(keyPath)) {
    throw new Error('يجب تحديد كل من LB_SSL_CERT و LB_SSL_KEY معًا لتفعيل HTTPS في موازن الأحمال');
  }
  if (env.NODE_ENV === 'production' && !isLoopbackHost(bindHost) && !certPath) {
    throw new Error('لا يُسمح بتشغيل موازن الأحمال بدون HTTPS على واجهة شبكة عامة في الإنتاج');
  }

  if (certPath && keyPath) {
    return {
      protocol: 'https',
      bindHost,
      server: https.createServer({
        cert: fs.readFileSync(path.resolve(__dirname, certPath)),
        key: fs.readFileSync(path.resolve(__dirname, keyPath)),
        minVersion: 'TLSv1.2',
      }, createLoadBalancerRequestHandler({ isHttps: true })),
    };
  }

  return {
    protocol: 'http',
    bindHost,
    server: http.createServer(createLoadBalancerRequestHandler({ isHttps: false })),
  };
}

if (require.main === module) {
  // Periodic Health Checks every 4 seconds
  const healthTimer = setInterval(async () => {
    for (const node of UPSTREAM_NODES) {
      await checkNodeHealth(node);
    }
  }, 4000);
  healthTimer.unref?.();

  const { server: lbServer, protocol, bindHost } = createLoadBalancerServer(process.env);
  lbServer.listen(LB_PORT, bindHost, async () => {
    console.log(`⚖️ [FOX.CLOUD Load Balancer]: Listening on ${protocol}://${bindHost}:${LB_PORT}`);
    console.log(`🎯 [Cluster Upstream]: Balancing between http://127.0.0.1:5000 & http://127.0.0.1:5001`);
    for (const node of UPSTREAM_NODES) {
      await checkNodeHealth(node);
    }
  });
}

module.exports = {
  isLoopbackHost,
  createLoadBalancerServer,
  createLoadBalancerRequestHandler,
};
