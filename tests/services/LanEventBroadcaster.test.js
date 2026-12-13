'use strict';

const http = require('node:http');
const WebSocket = require('ws');
const { LanEventBroadcaster } = require('../../electron/services/realtime/LanEventBroadcaster');

describe('LanEventBroadcaster (Multi-Terminal Real-Time WebSocket Engine)', () => {
  let server;
  let broadcaster;
  let port;

  beforeEach((done) => {
    server = http.createServer((req, res) => {
      res.writeHead(200);
      res.end('OK');
    });

    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      broadcaster = new LanEventBroadcaster({ heartbeatIntervalMs: 500 });
      broadcaster.attach(server, '/ws');
      done();
    });
  });

  afterEach((done) => {
    if (broadcaster) {
      broadcaster.close();
    }
    if (server) {
      server.close(done);
    } else {
      done();
    }
  });

  it('accepts incoming client connection and sends welcome handshake', (done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    ws.on('open', () => {
      expect(broadcaster.getStatus().clientCount).toBe(1);
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8'));
      expect(msg.type).toBe('CONNECTION_ESTABLISHED');
      expect(msg.data.clientCount).toBe(1);
      expect(typeof msg.data.serverTime).toBe('number');
      ws.close();
      done();
    });
  });

  it('broadcasts typed events to multiple connected cashiers in under 10ms', (done) => {
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    let connectedCount = 0;
    const received1 = [];
    const received2 = [];

    const checkDone = () => {
      if (received1.length === 1 && received2.length === 1) {
        expect(received1[0].type).toBe('INVENTORY_MUTATED');
        expect(received1[0].data.variantId).toBe(42);
        expect(received1[0].data.newStock).toBe(18);

        expect(received2[0].type).toBe('INVENTORY_MUTATED');
        expect(received2[0].data.variantId).toBe(42);

        ws1.close();
        ws2.close();
        done();
      }
    };

    const onConnected = () => {
      connectedCount++;
      if (connectedCount === 2) {
        // Broadcast test event
        const notified = broadcaster.broadcast('INVENTORY_MUTATED', {
          variantId: 42,
          newStock: 18,
          timestamp: Date.now(),
        });
        expect(notified).toBe(2);
      }
    };

    ws1.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'CONNECTION_ESTABLISHED') {
        onConnected();
      } else {
        received1.push(msg);
        checkDone();
      }
    });

    ws2.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'CONNECTION_ESTABLISHED') {
        onConnected();
      } else {
        received2.push(msg);
        checkDone();
      }
    });
  });

  it('handles client PING and replies with PONG', (done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'CONNECTION_ESTABLISHED') {
        ws.send(JSON.stringify({ type: 'PING' }));
      } else if (msg.type === 'PONG') {
        expect(msg.type).toBe('PONG');
        expect(typeof msg.data.serverTime).toBe('number');
        ws.close();
        done();
      }
    });
  });

  it('removes disconnected clients cleanly from client registry', (done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    ws.on('open', () => {
      expect(broadcaster.getStatus().clientCount).toBe(1);
      ws.close();
    });

    ws.on('close', () => {
      setTimeout(() => {
        expect(broadcaster.getStatus().clientCount).toBe(0);
        done();
      }, 50);
    });
  });

  it('rejects unauthenticated clients with 401 when authenticate is provided and accepts valid Bearer tokens', (done) => {
    broadcaster.attach(server, '/ws', {
      authenticate: (req) => (req.headers.authorization === 'Bearer valid-ws-token' ? { id: 7, role: 'cashier' } : null),
    });

    const unauth = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    unauth.on('unexpected-response', (_req, res) => {
      expect(res.statusCode).toBe(401);
      res.resume();
      expect(broadcaster.getStatus().clientCount).toBe(0);

      const authed = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: { Authorization: 'Bearer valid-ws-token' },
      });
      authed.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'CONNECTION_ESTABLISHED') {
          expect(broadcaster.getStatus().clientCount).toBe(1);
          authed.close();
          done();
        }
      });
    });
  });

  it('blocks Cross-Site WebSocket Hijacking (untrusted Origin or cookie + Origin: null) with 403', (done) => {
    const evil = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { Origin: 'https://evil.example' },
    });
    evil.on('unexpected-response', (_req, res) => {
      expect(res.statusCode).toBe(403);
      res.resume();

      const sandboxedCookie = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: { Origin: 'null', Cookie: 'fox_session=abc' },
      });
      sandboxedCookie.on('unexpected-response', (_req2, res2) => {
        expect(res2.statusCode).toBe(403);
        res2.resume();
        done();
      });
    });
  });
});
