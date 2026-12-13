const Database = require('better-sqlite3');
const { createLocalQueue } = require('../../electron/services/localQueue.service');

describe('localQueue.service', () => {
  let clock;
  let queue;
  const quiet = { error: () => {} };

  beforeEach(() => {
    clock = 1_000_000;
    queue = createLocalQueue(new Database(':memory:'), { now: () => clock, logger: quiet });
  });

  test('runs a due job once and removes it', async () => {
    const seen = [];
    queue.register('print', (payload) => { seen.push(payload.n); });
    queue.enqueue('print', { n: 1 });
    expect(await queue.processDue()).toBe(1);
    expect(await queue.processDue()).toBe(0);
    expect(seen).toEqual([1]);
  });

  test('waits for delayMs before running', async () => {
    const handler = jest.fn();
    queue.register('later', handler);
    queue.enqueue('later', {}, { delayMs: 5000 });
    await queue.processDue();
    expect(handler).not.toHaveBeenCalled();
    clock += 5000;
    await queue.processDue();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('retries with backoff then marks the job failed', async () => {
    const handler = jest.fn(() => { throw new Error('boom'); });
    queue.register('flaky', handler);
    queue.enqueue('flaky', {}, { maxAttempts: 2 });
    await queue.processDue();
    await queue.processDue(); // backoff not elapsed yet
    expect(handler).toHaveBeenCalledTimes(1);
    clock += 60_000;
    await queue.processDue();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(queue.stats()).toEqual([{ status: 'failed', n: 1 }]);
  });

  test('keeps a job whose handler is not registered', async () => {
    queue.enqueue('unknown', {});
    expect(await queue.processDue()).toBe(0);
    expect(queue.stats()).toEqual([{ status: 'pending', n: 1 }]);
  });
});
