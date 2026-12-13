const { normalizeRelease } = require('../../electron/services/releaseHistory.service');

describe('release history normalization', () => {
  test('returns only published releases with bounded text and a fixed GitHub URL', () => {
    const release = normalizeRelease({
      tag_name: 'v1.2.3',
      name: 'Fox update',
      body: '<script>not executable in the renderer</script>',
      published_at: '2026-12-10T12:00:00Z',
      draft: false,
      prerelease: false,
      html_url: 'https://attacker.example/release',
    });

    expect(release).toEqual({
      tag: 'v1.2.3',
      version: '1.2.3',
      name: 'Fox update',
      publishedAt: '2026-12-10T12:00:00.000Z',
      notes: '<script>not executable in the renderer</script>',
      url: 'https://github.com/ZiadMhmoud/fox-releases/releases/tag/v1.2.3',
    });
  });

  test('omits drafts, prereleases, and invalid tags', () => {
    expect(normalizeRelease({ tag_name: 'v1.0.0', draft: true })).toBeNull();
    expect(normalizeRelease({ tag_name: 'v1.0.0', prerelease: true })).toBeNull();
    expect(normalizeRelease({ tag_name: ' ' })).toBeNull();
    expect(normalizeRelease(null)).toBeNull();
  });
});

describe('release history fetching', () => {
  const { describeHttpError } = require('../../electron/services/releaseHistory.service');

  test('maps HTTP failures to short Arabic messages without raw status text', () => {
    expect(describeHttpError(404)).toMatch(/غير متاح/);
    expect(describeHttpError(403)).toMatch(/حد الطلبات/);
    expect(describeHttpError(503)).toMatch(/GitHub/);
    expect(describeHttpError(404)).not.toMatch(/HTTP/);
  });

  test('sorts newest first, keeps the last good list on failure, throttles forced refresh', async () => {
    jest.resetModules();
    const calls = [];
    let fail = false;
    jest.doMock('node:https', () => ({
      get: (_opts, cb) => {
        calls.push(1);
        const { EventEmitter } = require('node:events');
        const res = new EventEmitter();
        res.statusCode = fail ? 404 : 200;
        res.setEncoding = () => {};
        res.resume = () => {};
        const req = new EventEmitter();
        req.setTimeout = () => {};
        req.destroy = () => {};
        process.nextTick(() => {
          cb(res);
          res.emit('data', JSON.stringify([
            { tag_name: 'v1.0.1', published_at: '2026-01-01T00:00:00Z' },
            { tag_name: 'v1.0.2', published_at: '2026-02-01T00:00:00Z' },
          ]));
          res.emit('end');
        });
        return req;
      },
    }));
    const svc = require('../../electron/services/releaseHistory.service');

    const first = await svc.getReleaseHistory();
    expect(first.map((r) => r.tag)).toEqual(['v1.0.2', 'v1.0.1']);

    await svc.getReleaseHistory(true); // within 30s: served from cache
    expect(calls).toHaveLength(1);

    fail = true;
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const stale = await svc.getReleaseHistory(true); // fetch fails, last good list returned
    expect(calls).toHaveLength(2);
    expect(stale.map((r) => r.tag)).toEqual(['v1.0.2', 'v1.0.1']);
    jest.restoreAllMocks();
  });
});
