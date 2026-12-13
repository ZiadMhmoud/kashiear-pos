const https = require('node:https');

const OWNER = 'ZiadMhmoud';
const REPOSITORY = 'fox-releases';
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_RESPONSE_BYTES = 3 * 1024 * 1024;
const MAX_RELEASE_NOTES_LENGTH = 20_000;
const CACHE_DURATION_MS = 15 * 60 * 1000;
const MIN_REFRESH_INTERVAL_MS = 30 * 1000;

let cachedReleases = null;
let cachedAt = 0;
let pendingRequest = null;

// User-facing Arabic text; the raw status never reaches the UI.
function describeHttpError(status) {
  if (status === 404) return 'مستودع الإصدارات غير متاح حاليًا (غير منشور أو خاص). تواصل مع الدعم.';
  if (status === 403 || status === 429) return 'تم تجاوز حد الطلبات المسموح من GitHub. حاول بعد قليل.';
  if (status >= 500) return 'خدمة GitHub غير متاحة مؤقتًا. حاول بعد قليل.';
  return `تعذر تحميل سجل الإصدارات (رمز ${status}).`;
}

function normalizeRelease(release) {
  if (!release || release.draft || release.prerelease || typeof release.tag_name !== 'string') return null;
  const tag = release.tag_name.trim();
  if (!tag || tag.length > 128) return null;

  const publishedAt = typeof release.published_at === 'string' && !Number.isNaN(Date.parse(release.published_at))
    ? new Date(release.published_at).toISOString()
    : null;
  const notes = typeof release.body === 'string' ? release.body.slice(0, MAX_RELEASE_NOTES_LENGTH) : '';

  return {
    tag,
    version: tag.replace(/^v/i, ''),
    name: (typeof release.name === 'string' && release.name.trim() ? release.name.trim() : tag).slice(0, 160),
    publishedAt,
    notes,
    url: `https://github.com/${OWNER}/${REPOSITORY}/releases/tag/${encodeURIComponent(tag)}`,
  };
}

function fetchReleasePage(page) {
  return new Promise((resolve, reject) => {
    const request = https.get({
      hostname: 'api.github.com',
      path: `/repos/${OWNER}/${REPOSITORY}/releases?per_page=${PAGE_SIZE}&page=${page}`,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'FoxCloud-Desktop-Updater',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(describeHttpError(response.statusCode)));
        return;
      }

      let body = '';
      let size = 0;
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        size += Buffer.byteLength(chunk);
        if (size > MAX_RESPONSE_BYTES) {
          request.destroy(new Error('GitHub release history response exceeded the size limit'));
          return;
        }
        body += chunk;
      });
      response.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          if (!Array.isArray(parsed)) throw new Error('GitHub release history response is invalid');
          resolve(parsed);
        } catch (error) {
          reject(error);
        }
      });
    });

    request.setTimeout(10_000, () => {
      request.destroy(new Error('GitHub release history request timed out'));
    });
    request.on('error', reject);
  });
}

async function fetchAllReleases() {
  const releases = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = await fetchReleasePage(page);
    releases.push(...batch.map(normalizeRelease).filter(Boolean));
    if (batch.length < PAGE_SIZE) break;
  }
  // Newest first, whatever order GitHub returned (it sorts by creation, not publication).
  return releases.sort((a, b) => Date.parse(b.publishedAt || 0) - Date.parse(a.publishedAt || 0));
}

async function getReleaseHistory(forceRefresh = false) {
  const age = Date.now() - cachedAt;
  // Forced refresh is throttled: unauthenticated GitHub allows only 60 requests/hour per IP.
  const fresh = age < (forceRefresh ? MIN_REFRESH_INTERVAL_MS : CACHE_DURATION_MS);
  if (cachedReleases && fresh) return cachedReleases;
  if (pendingRequest) return pendingRequest;

  pendingRequest = fetchAllReleases()
    .then((releases) => {
      cachedReleases = releases;
      cachedAt = Date.now();
      return releases;
    })
    // Offline or rate-limited: keep showing the last good list instead of an empty error page.
    .catch((error) => {
      if (cachedReleases) return cachedReleases;
      throw error;
    })
    .finally(() => {
      pendingRequest = null;
    });

  return pendingRequest;
}

module.exports = { getReleaseHistory, normalizeRelease, describeHttpError };
