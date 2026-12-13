// Archived case documents are sealed on disk, open back to the same bytes, and a tampered file is refused.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mockUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-docs-test-'));
const mockDocs = new Map();
const mockPrivateCopies = [];
jest.mock('electron', () => ({
  app: { getPath: () => mockUserData },
  shell: { openPath: jest.fn(async () => '') },
}));
jest.mock('../../electron/security/privateTempFiles', () => {
  const actual = jest.requireActual('../../electron/security/privateTempFiles');
  return {
    ...actual,
    createPrivateCopy: (...args) => {
      const copy = actual.createPrivateCopy(...args);
      mockPrivateCopies.push(copy);
      return copy;
    },
  };
});
jest.mock('../../electron/repositories/cases.repository', () => ({
  createDocument: (data) => { mockDocs.set(1, { id: 1, ...data }); return mockDocs.get(1); },
  getDocumentById: (id) => mockDocs.get(Number(id)),
  getDocumentVersion: () => null,
}));
jest.mock('../../electron/services/caseAccess.service', () => ({
  assertCaseAccess: jest.fn(),
}));

const service = require('../../electron/services/caseDocuments.service');
const { shell } = require('electron');

const PLAIN = Buffer.from('privileged: client statement %PDF-1.4');

describe('case document encryption', () => {
  let source;
  beforeAll(() => {
    source = path.join(mockUserData, 'statement.txt');
    fs.writeFileSync(source, PLAIN);
  });
  afterAll(() => {
    mockPrivateCopies.forEach((copy) => copy.cleanup());
    fs.rmSync(mockUserData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('stores the file sealed, not as plain bytes', () => {
    const doc = service.createDocument({ case_id: 7, title: 'statement', source_path: source });
    const onDisk = fs.readFileSync(doc.file_path);
    expect(onDisk.subarray(0, 4).toString()).toBe('FXE1');
    expect(onDisk.includes(PLAIN)).toBe(false);
    expect(doc.file_size).toBe(PLAIN.length);
  });

  it('download gives back the original bytes', () => {
    const target = path.join(mockUserData, 'out.txt');
    service.downloadDocument(1, target);
    expect(fs.readFileSync(target).equals(PLAIN)).toBe(true);
  });

  it('open hands the viewer a plain temporary copy only', async () => {
    await service.openDocument(1);
    const opened = shell.openPath.mock.calls[0][0];
    expect(opened).not.toContain('case-documents');
    expect(fs.readFileSync(opened).equals(PLAIN)).toBe(true);
  });

  it('a file saved in plain form before encryption is sealed on the next archive action', () => {
    const legacy = path.join(mockUserData, 'case-documents', 'case-7', 'legacy.txt');
    fs.writeFileSync(legacy, PLAIN);
    service.migratePlaintextFiles(); // the first call already ran in this process, so reset by re-requiring
    jest.isolateModules(() => {
      require('../../electron/services/caseDocuments.service').migratePlaintextFiles();
    });
    expect(fs.readFileSync(legacy).subarray(0, 4).toString()).toBe('FXE1');
  });

  it('a tampered file is refused', () => {
    const file = mockDocs.get(1).file_path;
    const raw = fs.readFileSync(file);
    raw[raw.length - 1] ^= 0xff;
    fs.writeFileSync(file, raw);
    expect(() => service.downloadDocument(1, path.join(mockUserData, 'bad.txt'))).toThrow('تم العبث');
  });
});
