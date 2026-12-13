// SSRF guard: a user-supplied URL may only reach public internet hosts, never loopback, LAN, link-local or cloud-metadata addresses.
const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');

const blocked = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].forEach(([addr, prefix]) => blocked.addSubnet(addr, prefix, 'ipv4'));
[
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001::', 32], ['2002::', 16],
].forEach(([addr, prefix]) => blocked.addSubnet(addr, prefix, 'ipv6'));

const isBlockedAddress = (address) => blocked.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');

const BLOCKED_MESSAGE = 'الرابط يشير لعنوان داخلي أو غير مسموح';

// Used as the socket's DNS lookup: the address that passes the check is the very one connected to, so DNS rebinding cannot swap it afterwards.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    const list = Array.isArray(address) ? address : [{ address }]; // options.all gives an array
    if (list.some((entry) => isBlockedAddress(entry.address))) {
      return callback(Object.assign(new Error(BLOCKED_MESSAGE), { code: 'EBLOCKED' }));
    }
    return callback(null, address, family);
  });
}

// One POST over https that cannot reach internal addresses and never follows redirects (a 3xx just comes back as the status).
function safeHttpsPost(url, { headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      lookup: safeLookup,
    }, (res) => {
      clearTimeout(timer);
      res.resume();
      resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300 });
    });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), timeoutMs);
    req.on('error', (error) => { clearTimeout(timer); reject(error); });
    req.end(body);
  });
}

// Throws unless the URL is https and every address its host resolves to is public.
// Literal IPs skip the socket lookup, so this check is what covers them; safeLookup covers hostnames at connect time.
async function assertPublicHttpsUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('رابط غير صالح');
  }
  if (parsed.protocol !== 'https:') throw new Error('الرابط لازم يبدأ بـ https');
  // user:pass@ would be sent as Basic auth and sit in clear text in the DB and on screen.
  if (parsed.username || parsed.password) throw new Error('ممنوع وضع اسم مستخدم أو كلمة سر داخل الرابط');
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.promises.lookup(host, { all: true });
  if (!addresses.length || addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new Error(BLOCKED_MESSAGE);
  }
  return parsed;
}

module.exports = { assertPublicHttpsUrl, isBlockedAddress, safeLookup, safeHttpsPost, BLOCKED_MESSAGE };
