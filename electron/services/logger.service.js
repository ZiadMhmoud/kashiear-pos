// Centralised error logger for critical failures
// Writes to console.error and app data log file
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

function getLogFile() {
  const isDev = !app?.isPackaged;
  const baseDir = app?.getPath
    ? app.getPath('userData')
    : ((isDev && fs.existsSync(path.join(__dirname, '..', '..', 'data')))
        ? path.join(__dirname, '..', '..', 'data')
        : path.join(process.env.APPDATA || __dirname, 'kashiear'));
  // Ensure the 'kashiear' subdirectory exists
  const appDir = path.join(baseDir, 'kashiear');
  if (!fs.existsSync(appDir)) {
    fs.mkdirSync(appDir, { recursive: true });
  }
  const logsDir = path.join(appDir, 'logs');
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }
  return path.join(logsDir, 'error.log');
}

// The log is capped: past MAX_LOG_BYTES it moves to error.log.1 (replacing the older one) and starts again.
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function rotateIfLarge(logFile) {
  try {
    if (fs.statSync(logFile).size > MAX_LOG_BYTES) fs.renameSync(logFile, `${logFile}.1`);
  } catch {
    // no log yet, or it is locked: keep appending
  }
}

// Keys and tokens must never reach the log file or console.
const SECRET_PATTERNS = [
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/\b(sk|pk|rk|xox[bap]|ghp|gho|AIza)[-_A-Za-z0-9]{16,}/g, '[REDACTED]'],
  [/(["']?(?:api[_-]?key|api[_-]?secret|secret|token|password|authorization|x-api-key)["']?\s*[:=]\s*["']?)[^"'\s,&}]{4,}/gi, '$1[REDACTED]'],
];
function redact(text) {
  return SECRET_PATTERNS.reduce((out, [re, to]) => out.replace(re, to), String(text));
}

function logError(context, err) {
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] [${context}] ${redact(err instanceof Error ? err.stack : String(err))}\n`;
  try {
    const logFile = getLogFile();
    rotateIfLarge(logFile);
    fs.appendFileSync(logFile, message);
  } catch {
    // If logging fails, fallback to console only
  }
  console.error(message);
  try {
    require('./errorReporter.service').report(context, err);
  } catch {
    // reporting is best effort
  }
}

// Non-fatal problems: kept in the same rotating log file, but not forwarded to the error reporter.
function logWarn(context, detail) {
  const text = detail === undefined ? '' : ` ${detail instanceof Error ? detail.message : (typeof detail === 'string' ? detail : JSON.stringify(detail))}`;
  const message = redact(`[${new Date().toISOString()}] [WARN] ${context}${text}\n`);
  try {
    const logFile = getLogFile();
    rotateIfLarge(logFile);
    fs.appendFileSync(logFile, message);
  } catch {
    // best effort
  }
  console.warn(message.trimEnd());
}

module.exports = { logError, logWarn, redact, MAX_LOG_BYTES };
