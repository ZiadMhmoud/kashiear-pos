'use strict';

jest.mock('electron', () => ({
  app: { getPath: () => require('node:os').tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
}));

process.env.FOX_MOBILE_SCANNER_PORT = '0';

const https = require('node:https');
const WebSocket = require('ws');
const mobileScannerServer = require('../../electron/services/mobileScannerServer.service');

function httpsRequest(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, rejectUnauthorized: false, family: 4, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('mobileScannerServer.service', () => {
  beforeAll(async () => {
    await mobileScannerServer.getSessionWithQr();
  }, 15000);

  afterAll(async () => {
    await mobileScannerServer.stop();
  });

  it('starts HTTPS server, generates QR data URL, and serves scanner HTML & offline JS bundles', async () => {
    const session = await mobileScannerServer.getSessionWithQr();
    expect(session.isRunning).toBe(true);
    expect(session.port).toBeGreaterThan(0);
    expect(session.url).toMatch(/^https:\/\/.+:\d+\/s\/[A-Za-z0-9_-]{16,64}$/);
    expect(session.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const localPageUrl = session.localhostUrl;
    const htmlRes = await httpsRequest(localPageUrl);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers['content-type']).toContain('text/html');
    expect(htmlRes.text).toContain('ماسح الكاميرا');
    expect(htmlRes.text).toContain('zxing.min.js');
    expect(htmlRes.text).toContain('scanner.js');

    const zxingRes = await httpsRequest(`${localPageUrl}/zxing.min.js`);
    expect(zxingRes.status).toBe(200);
    expect(zxingRes.text).toContain('BrowserMultiFormatReader');

    const scriptRes = await httpsRequest(`${localPageUrl}/scanner.js`);
    expect(scriptRes.status).toBe(200);
    expect(scriptRes.text).toContain('BarcodeDetector');
  }, 10000);

  it('rejects invalid pairing tokens with 404', async () => {
    const session = await mobileScannerServer.getSessionWithQr();
    const res = await httpsRequest(`https://localhost:${session.port}/s/invalid_token_0000000000`);
    expect(res.status).toBe(404);
  });

  it('delivers barcodes over WebSocket, tracks connected count, and sends feedback ACKs', async () => {
    const session = await mobileScannerServer.getSessionWithQr();
    const received = [];
    const unsub = mobileScannerServer.onBarcodeScanned((scan) => received.push(scan));

    const wsUrl = session.localhostUrl.replace(/^https:/, 'wss:') + '/ws';
    const ws = new WebSocket(wsUrl, { rejectUnauthorized: false });

    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    expect(mobileScannerServer.buildStatusSnapshot().connectedCount).toBe(1);

    ws.send(JSON.stringify({
      type: 'SCAN',
      data: { barcode: '6221000123456', format: 'ean_13', scanId: 'scan-1' },
    }));

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(received.length).toBe(1);
    expect(received[0].barcode).toBe('6221000123456');
    expect(received[0].scanId).toBe('scan-1');

    const ackPromise = new Promise((resolve) => {
      ws.once('message', (raw) => resolve(JSON.parse(raw.toString('utf8'))));
    });

    mobileScannerServer.ackScan({
      scanId: 'scan-1',
      barcode: '6221000123456',
      status: 'ok',
      message: 'تمت الإضافة: مياه معدنية',
    });

    const ack = await ackPromise;
    expect(ack.type).toBe('SCAN_ACK');
    expect(ack.data.message).toBe('تمت الإضافة: مياه معدنية');

    ws.close();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(mobileScannerServer.buildStatusSnapshot().connectedCount).toBe(0);
    unsub();
  });

  it('accepts HTTP POST /scan from same origin and rejects cross-origin', async () => {
    const session = await mobileScannerServer.getSessionWithQr();
    const received = [];
    const unsub = mobileScannerServer.onBarcodeScanned((scan) => received.push(scan));

    const badOrigin = await httpsRequest(`${session.localhostUrl}/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ barcode: '111222333' }),
    });
    expect(badOrigin.status).toBe(403);

    const goodOrigin = await httpsRequest(`${session.localhostUrl}/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `https://localhost:${session.port}`,
      },
      body: JSON.stringify({ barcode: '111222333', scanId: 'http-1' }),
    });
    expect(goodOrigin.status).toBe(200);
    expect(JSON.parse(goodOrigin.text)).toMatchObject({ ok: true, barcode: '111222333' });
    expect(received.some((r) => r.barcode === '111222333')).toBe(true);
    unsub();
  });

  it('revokes old WebSocket sessions when resetSessionToken is called', async () => {
    const session1 = await mobileScannerServer.getSessionWithQr();
    const ws = new WebSocket(`${session1.localhostUrl.replace(/^https:/, 'wss:')}/ws`, {
      rejectUnauthorized: false,
    });
    await new Promise((resolve) => ws.once('open', resolve));

    const closePromise = new Promise((resolve) => {
      ws.once('close', (code) => resolve(code));
    });

    const session2 = await mobileScannerServer.resetSessionToken();
    const closeCode = await closePromise;
    expect(closeCode).toBe(4001);
    expect(session2.url).not.toBe(session1.url);

    const oldPageRes = await httpsRequest(session1.localhostUrl);
    expect(oldPageRes.status).toBe(404);
  });

  it('blocks cross-origin WebSocket upgrades with 403', async () => {
    const session = await mobileScannerServer.getSessionWithQr();
    const ws = new WebSocket(`${session.localhostUrl.replace(/^https:/, 'wss:')}/ws`, {
      rejectUnauthorized: false,
      headers: { Origin: 'https://evil.example' },
    });

    const status = await new Promise((resolve, reject) => {
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode);
      });
      ws.once('open', () => reject(new Error('Should not open cross-origin WS')));
      ws.once('error', () => {});
    });

    expect(status).toBe(403);
  });

  it('serves the page CSP (connect-src wss, no upgrade-insecure-requests) and counts HTTP-only phones via /ping', async () => {
    const session = await mobileScannerServer.getSessionWithQr();
    const page = await httpsRequest(session.localhostUrl);
    const csp = page.headers['content-security-policy'];
    expect(csp).toContain("connect-src 'self' wss: https:");
    expect(csp).not.toContain('upgrade-insecure-requests');

    const origin = `https://localhost:${session.port}`;
    const ping = await httpsRequest(`${session.localhostUrl}/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, Host: `localhost:${session.port}` },
      body: '{}',
    });
    expect(ping.status).toBe(200);

    const cert = await httpsRequest(`${session.localhostUrl}/cert.crt`);
    expect(cert.status).toBe(200);
    expect(cert.text).toContain('BEGIN CERTIFICATE');
    expect(cert.text).not.toContain('PRIVATE KEY');
    expect(mobileScannerServer.buildStatusSnapshot().connectedCount).toBeGreaterThanOrEqual(1);
  });
});
