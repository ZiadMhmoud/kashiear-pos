const { signedFetch, signAnswer } = require('../helpers/timeServer');

const TRIAL_START = Date.parse('2029-12-25T00:00:00.000Z');

describe('licenseClock.service', () => {
  const originalEndpoint = process.env.FOX_LICENSE_TIME_URL;
  const originalFetch = global.fetch;
  let licenseClock;

  beforeEach(() => {
    jest.resetModules();
    process.env.FOX_LICENSE_TIME_URL = 'https://license.example.com/api/license/time';
    global.fetch = jest.fn(signedFetch({ utc: '2030-01-02T03:04:05.000Z', trialStart: TRIAL_START }));
    licenseClock = require('../../electron/services/licenseClock.service');
  });

  afterEach(() => {
    licenseClock.resetForTesting();
    global.fetch = originalFetch;
    if (originalEndpoint === undefined) {
      delete process.env.FOX_LICENSE_TIME_URL;
    } else {
      process.env.FOX_LICENSE_TIME_URL = originalEndpoint;
    }
  });

  test('uses the HTTPS server UTC time and caches recent validation', async () => {
    const serverTime = Date.parse('2030-01-02T03:04:05.000Z');

    const firstTime = await licenseClock.getTrustedNow();
    const secondTime = await licenseClock.getTrustedNow();

    expect(firstTime).toBeGreaterThanOrEqual(serverTime);
    expect(firstTime).toBeLessThan(serverTime + 2000);
    expect(secondTime).toBeGreaterThanOrEqual(firstTime);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('reports how far the device clock is from the server UTC (null before the first answer)', async () => {
    expect(await licenseClock.getClockSkewMs()).toBeNull();
    await licenseClock.getTrustedNow();
    // The fake server says 2030; this machine is in the present, so the device looks years behind.
    expect(await licenseClock.getClockSkewMs()).toBeLessThan(-24 * 3600 * 1000);
    // A skew over the limit is confirmed with a fresh answer, not taken from the monotonic clock alone.
    expect(global.fetch).toHaveBeenCalledTimes(2);
    // Server unreachable: no verdict instead of a false alarm.
    global.fetch = jest.fn(async () => { throw new Error('offline'); });
    licenseClock.setAnchorStoreForTesting({ get: () => null, set: () => {} });
    expect(await licenseClock.getClockSkewMs()).toBeNull();
  });

  describe('connection status', () => {
    const { performance } = require('node:perf_hooks');
    afterEach(() => jest.restoreAllMocks());

    test('a failed check shows offline, and recheckIfFailed brings it back online without waiting for the cache', async () => {
      let clock = 1_000_000;
      jest.spyOn(performance, 'now').mockImplementation(() => clock);
      licenseClock.setAnchorStoreForTesting({ get: () => null, set: () => {} });
      await licenseClock.getTrustedNow(); // online, cache fresh
      global.fetch = jest.fn(async () => { throw new Error('timeout'); });
      clock += 16 * 60_000; // cache expired
      await licenseClock.getTrustedNow(); // fails, falls back to the session clock
      expect(licenseClock.getReachability()).toBe(false);

      await licenseClock.recheckIfFailed(); // too soon: no request
      expect(global.fetch).toHaveBeenCalledTimes(1);

      clock += 11_000;
      // The real server's clock moved on by the same 16 min 11 s (a frozen answer would count as a rollback).
      const later = new Date(Date.parse('2030-01-02T03:04:05.000Z') + 16 * 60_000 + 11_000).toISOString();
      global.fetch = jest.fn(signedFetch({ utc: later, trialStart: TRIAL_START }));
      await licenseClock.recheckIfFailed();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(licenseClock.getReachability()).toBe(true);
    });

    test('recheckIfFailed does nothing when there was no failure', async () => {
      await licenseClock.recheckIfFailed();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    test('hasNetworkAdapter ignores loopback and link-local addresses', () => {
      const os = require('node:os');
      const spy = jest.spyOn(os, 'networkInterfaces');
      spy.mockReturnValue({ lo: [{ address: '127.0.0.1', internal: true }], eth: [{ address: '169.254.3.4', internal: false }, { address: 'fe80::1', internal: false }] });
      expect(licenseClock.hasNetworkAdapter()).toBe(false);
      spy.mockReturnValue({ eth: [{ address: '192.168.1.20', internal: false }] });
      expect(licenseClock.hasNetworkAdapter()).toBe(true);
      spy.mockReturnValue({});
      expect(licenseClock.hasNetworkAdapter()).toBe(false);
    });

    test('uses Chromium net.fetch first, and the fallback gets its own deadline when that attempt fails', async () => {
      const netSignals = [];
      jest.doMock('electron', () => ({
        net: { fetch: jest.fn(async (url, options) => { netSignals.push(options.signal); throw new Error('net stalled'); }) },
      }));
      jest.resetModules();
      const clock = require('../../electron/services/licenseClock.service');
      clock.setAnchorStoreForTesting({ get: () => null, set: () => {} });
      const nodeSignals = [];
      const answer = signedFetch({ utc: '2030-01-02T03:04:05.000Z', trialStart: TRIAL_START });
      global.fetch = jest.fn(async (url, options) => { nodeSignals.push(options.signal); return answer(url, options); });

      await expect(clock.getTrustedNow()).resolves.toBeGreaterThan(0);
      expect(netSignals).toHaveLength(1);
      expect(nodeSignals).toHaveLength(1);
      expect(nodeSignals[0]).not.toBe(netSignals[0]);
      expect(nodeSignals[0].aborted).toBe(false);
      jest.dontMock('electron');
    });
  });

  describe('locked after the 10 offline days', () => {
    const DAY = 24 * 3600 * 1000;
    let clock;
    const lockedStore = () => {
      const data = new Map([
        ['license_time_anchor_server', String(Date.now() - 11 * DAY)],
        ['license_time_anchor_wall', String(Date.now() - 11 * DAY)],
      ]);
      return { data, get: (k) => data.get(k) ?? null, set: (k, v) => data.set(k, v) };
    };
    const { performance } = require('node:perf_hooks');

    beforeEach(() => {
      clock = 1_000_000;
      jest.spyOn(performance, 'now').mockImplementation(() => clock);
      licenseClock.setAnchorStoreForTesting(lockedStore());
    });
    afterEach(() => jest.restoreAllMocks());

    test('names the real network failure in the lock message', async () => {
      global.fetch = jest.fn(async () => { throw new Error('getaddrinfo ENOTFOUND'); });
      await expect(licenseClock.getTrustedNow()).rejects.toThrow(/10 أيام.*getaddrinfo ENOTFOUND/);
    });

    test('does not hit the dead connection on every call, only on a retry a few seconds later', async () => {
      global.fetch = jest.fn(async () => { throw new Error('offline'); });
      await expect(licenseClock.getTrustedNow()).rejects.toThrow();
      await expect(licenseClock.getTrustedNow()).rejects.toThrow();
      await expect(licenseClock.getTrustedNow()).rejects.toThrow();
      expect(global.fetch).toHaveBeenCalledTimes(1);

      clock += 6_000; // the user presses "re-check"
      await expect(licenseClock.getTrustedNow()).rejects.toThrow();
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    test('unlocks as soon as the server answers, even inside the 60 s failure window', async () => {
      global.fetch = jest.fn(async () => { throw new Error('offline'); });
      await expect(licenseClock.getTrustedNow()).rejects.toThrow();

      clock += 6_000;
      global.fetch = jest.fn(signedFetch({ utc: '2030-01-02T03:04:05.000Z', trialStart: TRIAL_START }));
      await expect(licenseClock.getTrustedNow()).resolves.toBeGreaterThanOrEqual(Date.parse('2030-01-02T03:04:05.000Z'));
      expect(licenseClock.getReachability()).toBe(true);
      // and the 10-day counter restarted, so the next calls need no server
      await licenseClock.getTrustedNow();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  test('sends this device and a fresh nonce, and saves the server trial start', async () => {
    const store = { data: new Map(), get: jest.fn(() => null), set: jest.fn((k, v) => store.data.set(k, v)) };
    licenseClock.setAnchorStoreForTesting(store);

    await licenseClock.getTrustedNow();

    const url = new URL(String(global.fetch.mock.calls[0][0]));
    expect(url.searchParams.get('device')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('nonce')).toMatch(/^[0-9a-f]{32}$/);
    expect(store.data.get('license_server_trial_start')).toBe(String(TRIAL_START));
  });

  test('rejects an answer signed by another key (fake local server)', async () => {
    const { privateKey: fakeKey } = require('node:crypto').generateKeyPairSync('ed25519');
    global.fetch = jest.fn(signedFetch({ utc: '2030-01-02T03:04:05.000Z', key: fakeKey }));
    licenseClock.setAnchorStoreForTesting({ get: () => null, set: () => {} }); // no offline anchor to fall back on

    await expect(licenseClock.getTrustedNow()).rejects.toThrow();
  });

  test('rejects a replayed answer made for another nonce', async () => {
    licenseClock.setAnchorStoreForTesting({ get: () => null, set: () => {} });
    global.fetch = jest.fn(async (url) => {
      const device = new URL(String(url)).searchParams.get('device');
      const old = signAnswer({ utc: '2030-01-02T03:04:05.000Z', trialStart: TRIAL_START, device, nonce: '0'.repeat(32) });
      return { ok: true, json: async () => old };
    });

    await expect(licenseClock.getTrustedNow()).rejects.toThrow();
  });

  test('rejects a non-HTTPS time endpoint', async () => {
    process.env.FOX_LICENSE_TIME_URL = 'http://license.example.com/api/license/time';

    await expect(licenseClock.getTrustedNow()).rejects.toThrow('يتطلب رابط HTTPS');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('packaged builds ignore a client-controlled environment URL', async () => {
    jest.doMock('electron', () => ({ app: { isPackaged: true } }));
    jest.doMock('node:fs', () => ({
      ...jest.requireActual('node:fs'),
      readFileSync: jest.fn(() => {
        const error = new Error('missing test config');
        error.code = 'ENOENT';
        throw error;
      }),
    }));
    jest.resetModules();
    const packagedClock = require('../../electron/services/licenseClock.service');

    await expect(packagedClock.getTrustedNow()).rejects.toThrow('غير مضبوط');
    expect(global.fetch).not.toHaveBeenCalled();

    jest.dontMock('electron');
    jest.dontMock('node:fs');
    packagedClock.resetForTesting();
  });

  describe('offline fallback', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const SERVER_TIME = Date.parse('2030-01-02T03:04:05.000Z');
    const WALL_AT_SYNC = 1_900_000_000_000;
    let store;
    let wallNow;
    let dateSpy;

    function makeStore(initial = {}) {
      const data = new Map(Object.entries(initial));
      return {
        data,
        get: jest.fn((key) => (data.has(key) ? data.get(key) : null)),
        set: jest.fn((key, value) => data.set(key, String(value))),
      };
    }

    function anchoredStore(lastSeen = WALL_AT_SYNC) {
      return makeStore({
        license_time_anchor_server: String(SERVER_TIME),
        license_time_anchor_wall: String(WALL_AT_SYNC),
        license_time_last_seen_wall: String(lastSeen),
      });
    }

    beforeEach(() => {
      wallNow = WALL_AT_SYNC;
      dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => wallNow);
      store = makeStore();
      licenseClock.setAnchorStoreForTesting(store);
    });

    afterEach(() => {
      dateSpy.mockRestore();
    });

    test('after a failed check the server is not asked again for a minute, then once more', async () => {
      const { performance } = require('node:perf_hooks');
      let mono = 5_000;
      const perf = jest.spyOn(performance, 'now').mockImplementation(() => mono);
      licenseClock.setAnchorStoreForTesting(anchoredStore());
      global.fetch = jest.fn(async () => { throw new Error('offline'); });

      for (let i = 0; i < 5; i++) await licenseClock.getTrustedNow();
      expect(global.fetch).toHaveBeenCalledTimes(1);

      mono += 61_000;
      await licenseClock.getTrustedNow();
      expect(global.fetch).toHaveBeenCalledTimes(2);
      perf.mockRestore();
    });

    test('the server is used again as soon as the retry window ends and it answers', async () => {
      const { performance } = require('node:perf_hooks');
      let mono = 5_000;
      const perf = jest.spyOn(performance, 'now').mockImplementation(() => mono);
      licenseClock.setAnchorStoreForTesting(anchoredStore());
      global.fetch = jest.fn(async () => { throw new Error('offline'); });
      await licenseClock.getTrustedNow();

      global.fetch = jest.fn(signedFetch({ utc: '2030-01-02T03:04:05.000Z', trialStart: TRIAL_START }));
      mono += 61_000;
      await licenseClock.getTrustedNow();
      mono += 1_000;
      await licenseClock.getTrustedNow(); // answered: cached again, no extra request
      expect(global.fetch).toHaveBeenCalledTimes(1);
      perf.mockRestore();
    });

    test('reachability: unknown before any check, true after an answer, false after a failure', async () => {
      expect(licenseClock.getReachability()).toBeNull();
      await licenseClock.getTrustedNow();
      expect(licenseClock.getReachability()).toBe(true);

      licenseClock.resetForTesting();
      licenseClock.setAnchorStoreForTesting(anchoredStore());
      global.fetch = jest.fn(async () => { throw new Error('offline'); });
      await licenseClock.getTrustedNow();
      expect(licenseClock.getReachability()).toBe(false);
    });

    test('a successful check saves an anchor for later offline use', async () => {
      await licenseClock.getTrustedNow();

      expect(Number(store.data.get('license_time_anchor_server'))).toBeGreaterThanOrEqual(SERVER_TIME);
      expect(store.data.get('license_time_anchor_wall')).toBe(String(WALL_AT_SYNC));
      expect(store.data.get('license_time_last_seen_wall')).toBe(String(WALL_AT_SYNC));
    });

    test('keeps working offline after a restart within the 10-day grace period', async () => {
      store = anchoredStore();
      licenseClock.setAnchorStoreForTesting(store);
      global.fetch.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
      wallNow = WALL_AT_SYNC + 9 * DAY;

      await expect(licenseClock.getTrustedNow()).resolves.toBe(SERVER_TIME + 9 * DAY);
      expect(store.data.get('license_time_last_seen_wall')).toBe(String(wallNow));
    });

    test('also falls back when the time server answers with an error', async () => {
      store = anchoredStore();
      licenseClock.setAnchorStoreForTesting(store);
      global.fetch.mockResolvedValue({ ok: false, status: 503 });
      wallNow = WALL_AT_SYNC + DAY;

      await expect(licenseClock.getTrustedNow()).resolves.toBe(SERVER_TIME + DAY);
    });

    test('blocks once the 10-day offline grace period is used up', async () => {
      store = anchoredStore();
      licenseClock.setAnchorStoreForTesting(store);
      global.fetch.mockRejectedValue(new Error('offline'));
      wallNow = WALL_AT_SYNC + 11 * DAY;

      await expect(licenseClock.getTrustedNow()).rejects.toThrow('اتصل بالإنترنت');
    });

    test('blocks when the device clock was turned back while offline', async () => {
      store = anchoredStore(WALL_AT_SYNC + 5 * DAY);
      licenseClock.setAnchorStoreForTesting(store);
      global.fetch.mockRejectedValue(new Error('offline'));
      wallNow = WALL_AT_SYNC + DAY;

      await expect(licenseClock.getTrustedNow()).rejects.toThrow('ساعة الجهاز');
    });

    test('a frozen wall clock cannot stop time: app running time still counts', async () => {
      store = anchoredStore();
      store.data.set('license_time_offline_runtime', String(11 * DAY));
      licenseClock.setAnchorStoreForTesting(store);
      global.fetch.mockRejectedValue(new Error('offline'));
      wallNow = WALL_AT_SYNC + 1000; // clock held at the moment of the last check

      await expect(licenseClock.getTrustedNow()).rejects.toThrow('اتصل بالإنترنت');
    });

    test('offline running time moves trusted time forward when the wall clock stands still', async () => {
      store = anchoredStore();
      store.data.set('license_time_offline_runtime', String(2 * DAY));
      licenseClock.setAnchorStoreForTesting(store);
      global.fetch.mockRejectedValue(new Error('offline'));
      wallNow = WALL_AT_SYNC + 1000;

      await expect(licenseClock.getTrustedNow()).resolves.toBe(SERVER_TIME + 2 * DAY);
    });

    test('a successful check resets the offline running time', async () => {
      store = anchoredStore();
      store.data.set('license_time_offline_runtime', String(5 * DAY));
      licenseClock.setAnchorStoreForTesting(store);

      await licenseClock.getTrustedNow();
      expect(store.data.get('license_time_offline_runtime')).toBe('0');
    });

    test('still needs the internet when no check ever succeeded', async () => {
      global.fetch.mockRejectedValue(new Error('offline'));

      await expect(licenseClock.getTrustedNow()).rejects.toThrow('تعذر التحقق من وقت الترخيص');
    });

    test('a later successful check clears a corrected clock', async () => {
      store = anchoredStore(WALL_AT_SYNC + 5 * DAY);
      licenseClock.setAnchorStoreForTesting(store);
      wallNow = WALL_AT_SYNC + DAY;

      await expect(licenseClock.getTrustedNow()).resolves.toBeGreaterThanOrEqual(SERVER_TIME);
      expect(store.data.get('license_time_last_seen_wall')).toBe(String(wallNow));
    });
  });
});
