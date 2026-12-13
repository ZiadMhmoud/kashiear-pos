'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { LanEventSubscriber } = require('../../electron/services/realtime/LanEventSubscriber');
const { LanEventBroadcaster } = require('../../electron/services/realtime/LanEventBroadcaster');
const { getOrCreateCert } = require('../../electron/security/sslCert');
const tlsPin = require('../../electron/security/tlsPin');

describe('LanEventSubscriber (Client Real-Time WebSocket Engine)', () => {
  let server;
  let wss;
  let port;
  let subscriber;

  beforeEach((done) => {
    subscriber = new LanEventSubscriber();
    server = http.createServer();
    wss = new WebSocket.Server({ server, path: '/ws' });

    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      done();
    });
  });

  afterEach((done) => {
    if (subscriber) {
      subscriber.stop();
    }
    if (wss) {
      wss.close();
    }
    if (server) {
      server.close(() => done());
    } else {
      done();
    }
  });

  test('normalizes HTTP and HTTPS URLs into WSS/WS URLs correctly', () => {
    expect(LanEventSubscriber.normalizeWsUrl('https://192.168.1.20:5443'))
      .toBe('wss://192.168.1.20:5443/ws');
    expect(LanEventSubscriber.normalizeWsUrl('http://192.168.1.15:5000'))
      .toBe('ws://192.168.1.15:5000/ws');
    expect(LanEventSubscriber.normalizeWsUrl('https://kashiear-master:5443/'))
      .toBe('wss://kashiear-master:5443/ws');
    expect(LanEventSubscriber.normalizeWsUrl('')).toBe('');
    expect(LanEventSubscriber.normalizeWsUrl(null)).toBe('');
  });

  test('connects to WebSocket server and receives pushed events in real-time', (done) => {
    const targetUrl = `http://127.0.0.1:${port}`;

    let connectedSocket = null;
    wss.on('connection', (socket) => {
      connectedSocket = socket;
    });

    const unsubscribe = subscriber.addListener((event) => {
      if (event.type === 'SUBSCRIBER_CONNECTED') {
        // Now broadcast a test event from server
        expect(connectedSocket).toBeDefined();
        connectedSocket.send(JSON.stringify({
          type: 'INVENTORY_MUTATED',
          data: { variantId: 42, delta: -2 },
          timestamp: Date.now(),
        }));
      } else if (event.type === 'INVENTORY_MUTATED') {
        expect(event.data.variantId).toBe(42);
        expect(event.data.delta).toBe(-2);
        unsubscribe();
        done();
      }
    });

    subscriber.start(targetUrl);
  });

  test('reports status accurately when connected and after stop', (done) => {
    const targetUrl = `http://127.0.0.1:${port}`;

    expect(subscriber.getStatus().isStopped).toBe(true);
    expect(subscriber.getStatus().isConnected).toBe(false);

    const unsubscribe = subscriber.addListener((event) => {
      if (event.type === 'SUBSCRIBER_CONNECTED') {
        const status = subscriber.getStatus();
        expect(status.isConnected).toBe(true);
        expect(status.isStopped).toBe(false);
        expect(status.targetBaseUrl).toBe(targetUrl);

        subscriber.stop();
        const stoppedStatus = subscriber.getStatus();
        expect(stoppedStatus.isConnected).toBe(false);
        expect(stoppedStatus.isStopped).toBe(true);
        unsubscribe();
        done();
      }
    });

    subscriber.start(targetUrl);
  });

  describe('TLS pinning and Bearer token auth over WSS', () => {
    let tmpDir;
    let tlsServer;
    let broadcaster;
    let baseUrl;
    let pin;

    beforeEach(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-ws-tls-'));
      const creds = getOrCreateCert(tmpDir);
      tlsServer = https.createServer({ key: creds.key, cert: creds.cert });
      broadcaster = new LanEventBroadcaster({ heartbeatIntervalMs: 5000 });
      broadcaster.attach(tlsServer, '/ws', {
        authenticate: (req) => (req.headers.authorization === 'Bearer ws-secret-token' ? { id: 1, role: 'cashier' } : null),
      });
      await new Promise((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
      baseUrl = `https://127.0.0.1:${tlsServer.address().port}`;
      pin = await tlsPin.fetchServerCertificate(baseUrl);
    });

    afterEach(async () => {
      subscriber.stop();
      broadcaster.close();
      tlsServer.closeIdleConnections?.();
      await new Promise((resolve) => tlsServer.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('connects over WSS when pinned cert and Bearer token are valid and receives events', (done) => {
      const unsubscribe = subscriber.addListener((event) => {
        if (event.type === 'SUBSCRIBER_CONNECTED') {
          broadcaster.broadcast('SALE_COMPLETED', { saleId: 501 });
        } else if (event.type === 'SALE_COMPLETED') {
          expect(event.data.saleId).toBe(501);
          unsubscribe();
          done();
        }
      });

      subscriber.start(baseUrl, { token: 'ws-secret-token', pin, deviceId: 'dev-1' });
    });

    test('stops reconnecting cleanly on 401 unauthorized token', (done) => {
      const unsubscribe = subscriber.addListener((event) => {
        if (event.type === 'SUBSCRIBER_AUTH_FAILED') {
          expect(event.data.statusCode).toBe(401);
          expect(subscriber.getStatus().isStopped).toBe(true);
          expect(subscriber.getStatus().isConnected).toBe(false);
          unsubscribe();
          done();
        }
      });

      subscriber.start(baseUrl, { token: 'wrong-token', pin });
    });

    test('rejects WSS connection when pinned certificate fingerprint does not match', (done) => {
      const forgedPin = { ...pin, fingerprint256: Array(32).fill('00').join(':') };
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      subscriber.start(baseUrl, { token: 'ws-secret-token', pin: forgedPin });

      setTimeout(() => {
        expect(subscriber.getStatus().isConnected).toBe(false);
        expect(broadcaster.getStatus().clientCount).toBe(0);
        subscriber.stop();
        warnSpy.mockRestore();
        done();
      }, 250);
    });
  });
});
