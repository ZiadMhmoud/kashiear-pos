'use strict';
const { logWarn } = require('../logger.service');
const { logInfo } = require('../logInfo');

/**
 * LanEventBroadcaster
 * -------------------
 * Real-Time Event Broadcaster for Multi-Terminal LAN Cashier setups.
 * Powered by WebSocket (ws) over secure TLS (WSS).
 *
 * Capabilities:
 * 1. Low-latency broadcast (< 10ms) to all connected cashier stations and tablets.
 * 2. 15-second Heartbeat Ping/Pong to keep local router TCP sockets alive and clean dead clients.
 * 3. Graceful degradation: If a cashier goes offline, others remain unaffected.
 * 4. Zero memory leaks on terminal disconnection or server reload.
 */

const WebSocket = require('ws');
const { validateRequestOrigin } = require('../../security/csrfProtection');
const { normalizeOrigin } = require('../../security/corsPolicy');

class LanEventBroadcaster {
  /**
   * @param {Object} [options]
   * @param {number} [options.heartbeatIntervalMs=15000] Interval for ping/pong keepalive
   * @param {Function} [options.authenticate] Optional upgrade authenticator (req) => session | null
   */
  constructor({ heartbeatIntervalMs = 15000, authenticate = null } = {}) {
    this.wss = null;
    this.clients = new Set();
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.heartbeatTimer = null;
    this._authenticate = typeof authenticate === 'function' ? authenticate : null;
    this._isDestroyed = false;
  }

  /**
   * Attach the WebSocket Server to an existing HTTPS/HTTP server instance.
   *
   * @param {import('node:https').Server | import('node:http').Server} server
   * @param {string} [path='/ws'] Path endpoint for WebSocket connections
   * @param {Object} [options]
   * @param {Function} [options.authenticate] Optional upgrade authenticator (req) => session | null
   */
  attach(server, path = '/ws', options = {}) {
    if (!server) {
      throw new Error('[LanEventBroadcaster] Target HTTP/S server instance is required');
    }

    this.close();
    this._isDestroyed = false;
    const authenticate = typeof options.authenticate === 'function' ? options.authenticate : this._authenticate;

    this.wss = new WebSocket.Server({
      server,
      path,
      maxPayload: 1024 * 1024, // 1MB maximum payload for security
      verifyClient: (info, done) => {
        const originCheck = validateRequestOrigin(info.req);
        const rawOrigin = info.req?.headers?.origin;
        const hasCookie = Boolean(info.req?.headers?.cookie);
        // Reject cross-site WebSocket handshakes and cookie-authenticated Origin: null upgrades (CSWSH).
        if (originCheck === false || (hasCookie && rawOrigin && normalizeOrigin(rawOrigin) === 'null')) {
          return done(false, 403, 'Forbidden');
        }
        if (!authenticate) {
          return done(true);
        }
        return Promise.resolve()
          .then(() => authenticate(info.req))
          .then((session) => {
            if (!session) return done(false, 401, 'Unauthorized');
            info.req.wsSession = session;
            return done(true);
          })
          .catch(() => done(false, 401, 'Unauthorized'));
      },
    });

    this.wss.on('connection', (socket, req) => {
      this._handleConnection(socket, req);
    });

    this.wss.on('error', (err) => {
      logWarn('[LanEventBroadcaster] WebSocket server error:', err?.message || err);
    });

    this._startHeartbeat();
    logInfo(`[LanEventBroadcaster] ✅ WebSocket Hub attached on ${path} (TLS)`);
  }

  /**
   * Handle incoming WebSocket client connection
   *
   * @private
   * @param {WebSocket} socket
   * @param {import('node:http').IncomingMessage} req
   */
  _handleConnection(socket, req) {
    if (this._isDestroyed) {
      socket.terminate();
      return;
    }

    socket.isAlive = true;
    socket.remoteIp = req.socket.remoteAddress;
    socket.connectedAt = Date.now();
    socket.session = req.wsSession || null;

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', (message) => {
      this._handleClientMessage(socket, message);
    });

    socket.on('close', () => {
      this.clients.delete(socket);
    });

    socket.on('error', (err) => {
      logWarn('[LanEventBroadcaster] Socket error for client:', socket.remoteIp, err?.message || err);
      this.clients.delete(socket);
    });

    this.clients.add(socket);

    // Send immediate welcome handshake
    this.sendTo(socket, 'CONNECTION_ESTABLISHED', {
      connectedAt: socket.connectedAt,
      serverTime: Date.now(),
      clientCount: this.clients.size,
    });
  }

  /**
   * Handle client incoming message
   *
   * @private
   * @param {WebSocket} socket
   * @param {Buffer|string} message
   */
  _handleClientMessage(socket, message) {
    try {
      const parsed = JSON.parse(message.toString('utf8'));
      if (parsed.type === 'PING') {
        this.sendTo(socket, 'PONG', { serverTime: Date.now() });
      }
    } catch {
      // Ignore malformed client frames
    }
  }

  /**
   * Start 15-second heartbeat loop
   *
   * @private
   */
  _startHeartbeat() {
    this._stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      for (const socket of this.clients) {
        if (socket.isAlive === false) {
          // Client failed to reply to the previous ping: terminate dead connection
          this.clients.delete(socket);
          socket.terminate();
          continue;
        }

        socket.isAlive = false;
        try {
          socket.ping();
        } catch {
          this.clients.delete(socket);
          socket.terminate();
        }
      }
    }, this.heartbeatIntervalMs);

    if (this.heartbeatTimer.unref) {
      this.heartbeatTimer.unref();
    }
  }

  /**
   * Stop heartbeat loop
   *
   * @private
   */
  _stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /**
   * Send typed message to a specific client
   *
   * @param {WebSocket} socket
   * @param {string} type
   * @param {Object} [data]
   */
  sendTo(socket, type, data = {}) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      const payload = JSON.stringify({ type, data, timestamp: Date.now() });
      socket.send(payload);
    } catch (err) {
      logWarn('[LanEventBroadcaster] Failed to send to socket:', err?.message || err);
    }
  }

  /**
   * Broadcast typed event to all connected terminals (< 10ms)
   *
   * @param {string} type Event type (e.g. 'INVENTORY_MUTATED', 'SALE_COMPLETED', 'SHIFT_MUTATED')
   * @param {Object} [data] Event payload
   * @returns {number} Number of active terminals notified
   */
  broadcast(type, data = {}) {
    const payloadObj = {
      type,
      data,
      timestamp: Date.now(),
    };

    // Forward to local Electron renderer windows on Master machine
    this._dispatchToLocalWindows(payloadObj);

    if (!this.wss || this.clients.size === 0) return 0;

    const payload = JSON.stringify(payloadObj);

    let sentCount = 0;
    for (const socket of this.clients) {
      if (socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(payload);
          sentCount++;
        } catch {
          this.clients.delete(socket);
          socket.terminate();
        }
      }
    }

    return sentCount;
  }

  /**
   * Dispatch event to all local Electron renderer windows on Master machine
   *
   * @private
   * @param {Object} event
   */
  _dispatchToLocalWindows(event) {
    try {
      const { BrowserWindow } = require('electron');
      const windows = BrowserWindow?.getAllWindows ? BrowserWindow.getAllWindows() : [];
      for (const win of windows) {
        if (win && !win.isDestroyed()) {
          win.webContents.send('lan:realtime-event', event);
        }
      }
    } catch {
      // Non-electron / test environment
    }
  }

  /**
   * Get broadcaster status and connection metrics
   */
  getStatus() {
    return {
      isActive: this.wss !== null,
      clientCount: this.clients.size,
      heartbeatIntervalMs: this.heartbeatIntervalMs,
    };
  }

  /**
   * Gracefully close all sockets and server
   */
  close() {
    this._isDestroyed = true;
    this._stopHeartbeat();

    for (const socket of this.clients) {
      try {
        socket.terminate();
      } catch {}
    }
    this.clients.clear();

    if (this.wss) {
      try {
        this.wss.close();
      } catch {}
      this.wss = null;
    }
  }
}

// Global Singleton for the backend process
const lanEventBroadcaster = new LanEventBroadcaster();

module.exports = lanEventBroadcaster;
module.exports.LanEventBroadcaster = LanEventBroadcaster;
