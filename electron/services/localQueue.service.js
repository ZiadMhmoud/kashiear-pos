// Local job queue on SQLite (no Redis). At-least-once: a job is deleted only after its handler succeeds,
// so handlers must be safe to run twice. Failures retry with exponential backoff, then stay as 'failed' for inspection.
// shortcut: one job at a time, in id order; fine for retries/printing/sync pushes, split per type if one slow job blocks others.
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 2 * 60 * 60_000;
const BATCH = 20;

function createLocalQueue(db, { now = () => Date.now(), logger = console } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      run_at INTEGER NOT NULL,
      last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_local_jobs_due ON local_jobs(status, run_at);
  `);

  const handlers = new Map();
  let running = false;

  function register(type, handler) {
    handlers.set(type, handler);
  }

  function enqueue(type, payload = {}, { delayMs = 0, maxAttempts = 5 } = {}) {
    if (!type) throw new Error('نوع المهمة مطلوب');
    const info = db.prepare(
      'INSERT INTO local_jobs (type, payload, max_attempts, run_at) VALUES (?, ?, ?, ?)'
    ).run(type, JSON.stringify(payload), maxAttempts, now() + delayMs);
    return Number(info.lastInsertRowid);
  }

  async function processDue() {
    if (running) return 0; // an interval tick must not overlap a slow run
    running = true;
    let done = 0;
    try {
      const rows = db.prepare(
        "SELECT * FROM local_jobs WHERE status = 'pending' AND run_at <= ? ORDER BY id LIMIT ?"
      ).all(now(), BATCH);
      for (const job of rows) {
        const handler = handlers.get(job.type);
        if (!handler) continue; // handler not registered yet: leave the job for a later start
        try {
          await handler(JSON.parse(job.payload), job);
          db.prepare('DELETE FROM local_jobs WHERE id = ?').run(job.id);
          done += 1;
        } catch (error) {
          const attempts = job.attempts + 1;
          const dead = attempts >= job.max_attempts;
          const delay = Math.min(BASE_DELAY_MS * 2 ** (attempts - 1), MAX_DELAY_MS);
          db.prepare('UPDATE local_jobs SET attempts = ?, status = ?, run_at = ?, last_error = ? WHERE id = ?')
            .run(attempts, dead ? 'failed' : 'pending', now() + delay, String(error?.message || error), job.id);
          if (dead) logger.error?.(`[LocalQueue] job ${job.id} (${job.type}) failed for good:`, error?.message);
        }
      }
    } finally {
      running = false;
    }
    return done;
  }

  const stats = () => db.prepare('SELECT status, COUNT(*) AS n FROM local_jobs GROUP BY status').all();

  return { register, enqueue, processDue, stats };
}

let shared = null;
function getLocalQueue() {
  if (!shared) shared = createLocalQueue(require('../database/db').db);
  return shared;
}

module.exports = { createLocalQueue, getLocalQueue };
