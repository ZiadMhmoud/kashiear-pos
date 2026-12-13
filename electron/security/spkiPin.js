// Optional public-key pinning for the cloud sync server.
//
// The server certificate is still checked against the normal CA store first. On top of that, when the shop owner
// turned pinning on, at least one certificate in the presented chain (the server's own or its issuing CA) must have
// a public key whose SHA-256 is in the pinned list. Pinning the key, not the whole certificate, and allowing the
// issuer, means a normal certificate renewal keeps working; a forged certificate from some other CA does not.
// A mismatch fails closed (nothing is sent) with code CERT_PIN_MISMATCH.
const tls = require('node:tls');
const https = require('node:https');
const crypto = require('node:crypto');

const PIN = /^[0-9a-f]{64}$/;

function spkiHash(raw) {
  const key = new crypto.X509Certificate(raw).publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(key).digest('hex');
}

/** SPKI hashes of a peer certificate and its issuers, leaf first (stops at a self-signed root). */
function chainHashes(cert) {
  const hashes = [];
  const seen = new Set();
  for (let current = cert; current?.raw && !seen.has(current.fingerprint256); current = current.issuerCertificate) {
    seen.add(current.fingerprint256);
    hashes.push(spkiHash(current.raw));
  }
  return hashes;
}

function isValidPin(value) {
  return PIN.test(String(value || ''));
}

function mismatch() {
  const error = new Error('شهادة خادم المزامنة لا تطابق التثبيت المحفوظ');
  error.code = 'CERT_PIN_MISMATCH';
  return error;
}

/** checkServerIdentity that adds the pin test after the normal hostname check. */
function buildCheck(pins) {
  return (host, cert) => {
    const normal = tls.checkServerIdentity(host, cert);
    if (normal) return normal;
    return chainHashes(cert).some((hash) => pins.includes(hash)) ? undefined : mismatch();
  };
}

/** A fetch-compatible function that only talks to a server matching the pins. */
function makePinnedFetch(pins, { ca } = {}) {
  const check = buildCheck(pins);
  return (url, { method = 'GET', headers = {}, body, signal } = {}) => new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request(target, {
      method, headers, signal, checkServerIdentity: check, agent: false, ...(ca ? { ca } : {}),
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: { get: (name) => res.headers[String(name).toLowerCase()] ?? null },
          json: async () => JSON.parse(raw.toString('utf8')),
          arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length),
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** What the server presents right now, for the owner to confirm before pinning: { leaf, issuer, subject, validTo }. */
function inspectServer(baseUrl, { timeoutMs = 5000, ca } = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:') return Promise.reject(new Error('المزامنة السحابية تتطلب HTTPS'));
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: url.hostname,
      port: Number(url.port) || 443,
      servername: url.hostname,
      rejectUnauthorized: true, // only a certificate the system already trusts can be pinned
      timeout: timeoutMs,
      ...(ca ? { ca } : {}),
    });
    socket.once('secureConnect', () => {
      try {
        const cert = socket.getPeerCertificate(true);
        const hashes = chainHashes(cert);
        socket.end();
        resolve({
          leaf: hashes[0],
          issuer: hashes[1] || null,
          subject: cert.subject?.CN || '',
          validTo: cert.valid_to || '',
        });
      } catch (error) {
        socket.destroy();
        reject(error);
      }
    });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('انتهت مهلة الاتصال بالخادم')); });
    socket.once('error', (error) => reject(new Error(`تعذر قراءة شهادة الخادم: ${error.message}`)));
  });
}

module.exports = { isValidPin, chainHashes, spkiHash, buildCheck, makePinnedFetch, inspectServer };
