// Optional public-key pinning for the cloud sync server, against a real local TLS server.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawnSync } = require('node:child_process');
const spki = require('../../electron/security/spkiPin');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spki-'));
const made = spawnSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'),
  '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-days', '2',
]);
const haveOpenssl = !made.error && made.status === 0;
const maybe = haveOpenssl ? describe : describe.skip;

maybe('spki pinning', () => {
  let server;
  let url;
  let ca;
  let goodPin;

  beforeAll(async () => {
    ca = fs.readFileSync(path.join(dir, 'c.pem'));
    goodPin = spki.spkiHash(new (require('node:crypto').X509Certificate)(ca).raw);
    server = https.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: ca }, (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end('{"ok":true}');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `https://localhost:${server.address().port}/x`;
  });
  afterAll(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  test('inspectServer reports the key hash the owner will pin', async () => {
    const found = await spki.inspectServer(url, { ca });
    expect(found.leaf).toBe(goodPin);
    expect(found.subject).toBe('localhost');
  });

  test('a matching pin lets the request through', async () => {
    const response = await spki.makePinnedFetch([goodPin], { ca })(url);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  test('any pin in the list is enough (leaf or issuer)', async () => {
    const response = await spki.makePinnedFetch(['f'.repeat(64), goodPin], { ca })(url);
    expect(response.ok).toBe(true);
  });

  test('a different key is refused with a pin-mismatch code, even though the certificate itself is trusted', async () => {
    await expect(spki.makePinnedFetch(['0'.repeat(64)], { ca })(url)).rejects.toMatchObject({ code: 'CERT_PIN_MISMATCH' });
  });

  test('a certificate the CA store does not trust is refused whatever the pin says', async () => {
    await expect(spki.makePinnedFetch([goodPin])(url)).rejects.toBeTruthy();
  });
});

test('isValidPin accepts only a sha-256 hex string', () => {
  expect(spki.isValidPin('a'.repeat(64))).toBe(true);
  expect(spki.isValidPin('A'.repeat(64))).toBe(false);
  expect(spki.isValidPin('abc')).toBe(false);
});
