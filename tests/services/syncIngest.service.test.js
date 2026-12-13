// Cloud sync, server side: what a device may push and how it is stored.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { SYNC_TABLES: LOCAL_TABLES } = require('../../electron/database/migrations/syncMetadata');
const { closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const sync = require('../../electron/services/syncIngest.service');

const UUID_A = '11111111-1111-4111-8111-111111111111';
const record = (over = {}) => ({ table: 'sales', uuid: UUID_A, updated_at: '2026-01-01T00:00:00.000Z', data: { id: 1 }, ...over });

afterAll(() => closeDatabase());

test('server accepts exactly the tables the desktop syncs', () => {
  expect(sync.SYNC_TABLES).toEqual(LOCAL_TABLES);
});

describe('validateBatch', () => {
  test.each([
    ['empty batch', { records: [] }],
    ['too many rows', { records: Array(sync.MAX_RECORDS + 1).fill(record()) }],
    ['unknown table', { records: [record({ table: 'not_a_table' })] }],
    ['bad uuid', { records: [record({ uuid: '1; DROP TABLE x' })] }],
    ['bad timestamp', { records: [record({ updated_at: 'yesterday' })] }],
    ['data not an object', { records: [record({ data: [1] })] }],
  ])('rejects %s with 400', (_name, body) => {
    expect(() => sync.validateBatch(body)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  test('keeps only the newest copy of a row sent twice', () => {
    const rows = sync.validateBatch({ records: [
      record({ updated_at: '2026-01-02T00:00:00Z', data: { v: 2 } }),
      record({ updated_at: '2026-01-01T00:00:00Z', data: { v: 1 } }),
    ] });
    expect(rows).toEqual([expect.objectContaining({ data: { v: 2 }, updated_at: '2026-01-02T00:00:00.000Z' })]);
  });

  test('pulls a timestamp from the future back to the server clock', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    const [row] = sync.validateBatch({ records: [record({ updated_at: '2030-01-01T00:00:00Z' })] }, now);
    expect(Date.parse(row.updated_at)).toBe(now + 5 * 60 * 1000);
  });
});

test('readDeviceKey only accepts a well-formed device key', () => {
  const key = sync.newDeviceKey();
  expect(sync.readDeviceKey({ headers: { authorization: `Bearer ${key}` } })).toBe(key);
  expect(sync.readDeviceKey({ headers: { authorization: 'Bearer eyJhbGciOi.jwt.token' } })).toBeNull();
  expect(sync.readDeviceKey({ headers: {} })).toBeNull();
});

test('findDevice looks the key up by hash, never in plain text', async () => {
  const query = jest.fn().mockResolvedValue({ rows: [{ id: 3, branch_id: 2 }] });
  const key = sync.newDeviceKey();
  await expect(sync.findDevice(query, key)).resolves.toEqual({ id: 3, branch_id: 2 });
  expect(query.mock.calls[0][1]).toEqual([sync.hashKey(key)]);
  expect(JSON.stringify(query.mock.calls)).not.toContain(key);
});

test('ingest writes rows under the pushing device and branch only', async () => {
  const query = jest.fn().mockResolvedValue({ rows: [] });
  const rows = sync.validateBatch({ records: [record()] });
  await expect(sync.ingest(query, { id: 3, branch_id: 2 }, rows)).resolves.toEqual({ accepted: 1 });
  const [sql, params] = query.mock.calls[0];
  expect(sql).toContain('WHERE sync_records.updated_at <= EXCLUDED.updated_at');
  expect(params.slice(0, 5)).toEqual([3, 2, ['sales'], [UUID_A], ['2026-01-01T00:00:00.000Z']]);
  expect(params[5]).toEqual(['{"id":1}']);
});

test('employee secrets are dropped on the server even if a client sends them', () => {
  const [row] = sync.validateBatch({ records: [record({ table: 'users', data: { id: 1, username: 'a', password_hash: 'x', recovery_key_hash: 'y' } })] });
  expect(row.data).toEqual({ id: 1, username: 'a' });
});

test('server and desktop exclude the same columns', () => {
  expect(sync.EXCLUDED_COLUMNS).toEqual(require('../../electron/database/migrations/syncMetadata').SYNC_EXCLUDED_COLUMNS);
});

test('findDevice reports an ended subscription', async () => {
  const query = jest.fn().mockResolvedValue({ rows: [{ id: 3, branch_id: 2, expired: true }] });
  await expect(sync.findDevice(query, sync.newDeviceKey())).resolves.toMatchObject({ expired: true });
  expect(query.mock.calls[0][0]).toContain('expires_at');
});

const UUID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('a deleted row is removed from the cloud, not stored as an empty row', async () => {
  const query = jest.fn().mockResolvedValue({ rows: [] });
  const rows = sync.validateBatch({ records: [record({ deleted: true, data: {} }), record({ uuid: UUID_B })] });
  await expect(sync.ingest(query, { id: 3, branch_id: 2 }, rows)).resolves.toEqual({ accepted: 2 });
  expect(query.mock.calls[0][0]).toContain('DELETE FROM sync_records');
  expect(query.mock.calls[0][1][2]).toEqual([UUID_A]);
  expect(query.mock.calls[1][1][3]).toEqual([UUID_B]);
});

describe('validateFile', () => {
  const crypto = require('node:crypto');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('body')]);
  const body = (over = {}) => ({
    sha256: crypto.createHash('sha256').update(png).digest('hex'), mime: 'image/png', data: png.toString('base64'), ...over,
  });

  test('accepts a real picture', () => {
    expect(sync.validateFile(body()).buffer.equals(png)).toBe(true);
  });
  test.each([
    ['wrong hash', { sha256: 'a'.repeat(64) }],
    ['bad hash format', { sha256: 'xyz' }],
    ['type not allowed', { mime: 'text/html' }],
    ['content is not the claimed type', { mime: 'image/jpeg' }],
    ['too big', { data: Buffer.alloc(sync.MAX_FILE_BYTES + 1, 1).toString('base64') }],
  ])('rejects %s with 400', (_n, over) => {
    expect(() => sync.validateFile(body(over))).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('restore reads', () => {
  test('pullRecords pages from the cursor and only for allowed tables', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ uuid: UUID_A, updated_at: '2026-01-01T00:00:00.000Z', data: { id: 1 } }] });
    const page = await sync.pullRecords(query, 7, { table: 'sales', after: '2026-01-01T00:00:00.000Z', afterUuid: UUID_A, limit: 1 });
    expect(page).toEqual({ records: [{ table: 'sales', uuid: UUID_A, updated_at: '2026-01-01T00:00:00.000Z', data: { id: 1 } }], hasMore: true });
    expect(query.mock.calls[0][1]).toEqual([7, 'sales', '2026-01-01T00:00:00.000Z', UUID_A, 1]);
    await expect(sync.pullRecords(query, 7, { table: 'pg_shadow' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(sync.pullRecords(query, 7, { table: 'sales', afterUuid: '1; DROP' })).rejects.toMatchObject({ statusCode: 400 });
  });

  test('findRestoreSource never picks the requesting device itself', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ id: 4 }] });
    await expect(sync.findRestoreSource(query, { id: 9, branch_id: 2 })).resolves.toBe(4);
    expect(query.mock.calls[0][1]).toEqual([2, 9]);
    expect(query.mock.calls[0][0]).toContain('d.id <> $2');
  });
});
