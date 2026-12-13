const helmet = require('helmet');

const API_CSP_OPTIONS = {
  useDefaults: false,
  directives: {
    'default-src': ["'none'"],
    'frame-ancestors': ["'none'"],
  },
};

function createHelmetMiddleware({ isHttps = false, contentSecurityPolicy = API_CSP_OPTIONS } = {}) {
  return helmet({
    contentSecurityPolicy,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    dnsPrefetchControl: { allow: false },
    frameguard: { action: 'deny' },
    ieNoOpen: true,
    noSniff: true,
    originAgentCluster: true,
    permittedCrossDomainPolicies: { permittedPolicies: 'none' },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: isHttps ? { maxAge: 31536000, includeSubDomains: true } : false,
    xPoweredBy: true,
    xssFilter: true,
  });
}

const helmetHttpMiddleware = createHelmetMiddleware({ isHttps: false });
const helmetHttpsMiddleware = createHelmetMiddleware({ isHttps: true });

function invokeHelmetSync(middleware, res, req = { headers: {} }) {
  const targetRes = typeof res.removeHeader === 'function'
    ? res
    : Object.assign(Object.create(res), { removeHeader: () => {} });
  let middlewareError = null;
  middleware(req, targetRes, (err) => {
    if (err) middlewareError = err;
  });
  if (middlewareError) {
    throw middlewareError;
  }
}

function captureHelmetHeaders({ isHttps = false, contentSecurityPolicy = API_CSP_OPTIONS } = {}) {
  const captured = {};
  const mw = createHelmetMiddleware({ isHttps, contentSecurityPolicy });
  invokeHelmetSync(mw, {
    setHeader(name, value) { captured[name] = value; },
    getHeader(name) { return captured[name]; },
    removeHeader(name) { delete captured[name]; },
  });
  captured['Cache-Control'] = 'no-store';
  return Object.freeze(captured);
}

// Headers every API response carries (powered by Helmet), plus Cache-Control: no-store.
const SECURITY_HEADERS = captureHelmetHeaders({ isHttps: false });

// Anything that is not explicitly development or test counts as production.
function isProduction() {
  return !['development', 'test'].includes(process.env.NODE_ENV);
}

function applySecurityHeaders(res, {
  isHttps = false,
  req = { headers: {} },
  contentSecurityPolicy = API_CSP_OPTIONS,
} = {}) {
  const middleware = contentSecurityPolicy === API_CSP_OPTIONS
    ? (isHttps ? helmetHttpsMiddleware : helmetHttpMiddleware)
    : createHelmetMiddleware({ isHttps, contentSecurityPolicy });
  invokeHelmetSync(middleware, res, req);
  res.setHeader('Cache-Control', 'no-store');
}

module.exports = {
  SECURITY_HEADERS,
  API_CSP_OPTIONS,
  isProduction,
  applySecurityHeaders,
  createHelmetMiddleware,
  captureHelmetHeaders,
};
