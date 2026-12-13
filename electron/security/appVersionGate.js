// Lets the server refuse apps older than MIN_APP_VERSION (set it in the server environment).
function parse(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || '').trim().replace(/^v/i, ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isOlder(version, minimum) {
  const a = parse(version);
  const b = parse(minimum);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

// Returns a 426 body when the caller must update, otherwise null. A caller that sends no version
// (browser, mobile, old build) is let through: only a known-old desktop app is blocked.
function checkAppVersion(req, minimum = process.env.MIN_APP_VERSION) {
  if (!minimum) return null;
  const sent = req.headers?.['x-app-version'];
  if (!sent || !isOlder(sent, minimum)) return null;
  return {
    code: 'APP_UPDATE_REQUIRED',
    minVersion: String(minimum),
    error: `هذا الإصدار من التطبيق (${sent}) قديم. حدّث التطبيق إلى ${minimum} أو أحدث للمتابعة.`,
  };
}

module.exports = { isOlder, checkAppVersion };
