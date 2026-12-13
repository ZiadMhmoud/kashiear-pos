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
      url: 'https://github.com/ZIADMMX/fox-releases/releases/tag/v1.2.3',
    });
  });

  test('omits drafts, prereleases, and invalid tags', () => {
    expect(normalizeRelease({ tag_name: 'v1.0.0', draft: true })).toBeNull();
    expect(normalizeRelease({ tag_name: 'v1.0.0', prerelease: true })).toBeNull();
    expect(normalizeRelease({ tag_name: ' ' })).toBeNull();
    expect(normalizeRelease(null)).toBeNull();
  });
});
