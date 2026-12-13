// Case documents on the real database: versions, restore, delete, and the refusals around file paths.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mockUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-casedocs-'));
jest.mock('electron', () => ({
  app: { getPath: () => mockUserData },
  shell: { openPath: jest.fn(async () => '') },
}));
jest.mock('../../electron/services/notifications.service', () => ({ notify: jest.fn(() => ({ id: 1 })) }));

const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const casesService = require('../../electron/services/cases.service');
const { shell } = require('electron');

describe('case documents', () => {
  let userId; let caseId; let doc;
  const write = (name, text) => {
    const file = path.join(mockUserData, name);
    fs.writeFileSync(file, text);
    return file;
  };

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    runAllMigrations();
    userId = Number(db.prepare("INSERT INTO users (username, password_hash, role, full_name, is_active) VALUES ('d1', 'x', 'admin', 'محامي', 1)").run().lastInsertRowid);
    const client = Number(db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run('موكل المستندات', '0100').lastInsertRowid);
    caseId = casesService.createCase({
      case_number: '90 لسنة 2026', court_name: 'محكمة شمال القاهرة', client_id: client, opponent_name: 'خصم',
      subject: 'مطالبة', case_type: 'civil', conflict_acknowledged: true, assigned_lawyer_id: userId,
    }).id;
  });
  afterAll(() => {
    console.log.mockRestore();
    closeDatabase();
    fs.rmSync(mockUserData, { recursive: true, force: true });
  });

  test('creating archives the file and records version 1', () => {
    doc = casesService.createDocument({ case_id: caseId, title: 'صحيفة الدعوى', source_path: write('v1.txt', 'one'), uploaded_by: userId });
    expect(doc.version).toBe(1);
    expect(doc.file_path).toContain('case-documents');
    expect(casesService.getDocumentVersions(doc.id).map((v) => v.version)).toEqual([1]);
    expect(casesService.getDocumentsByCaseId(caseId)).toHaveLength(1);
  });

  test('uploading a new file adds a version and keeps the old one', () => {
    const updated = casesService.updateDocument(doc.id, { title: 'صحيفة الدعوى', source_path: write('v2.txt', 'two'), uploaded_by: userId });
    expect(updated.version).toBe(2);
    expect(casesService.getDocumentVersions(doc.id).map((v) => v.version)).toEqual([2, 1]);
  });

  test('restoring an old version makes it the newest, history is kept', async () => {
    const restored = casesService.restoreDocumentVersion(doc.id, 1, userId);
    expect(restored.version).toBe(3);
    expect(casesService.getDocumentVersions(doc.id)).toHaveLength(3);
    const out = path.join(mockUserData, 'restored.txt');
    casesService.downloadDocument(doc.id, out);
    expect(fs.readFileSync(out, 'utf8')).toBe('one');
    await casesService.openDocument(doc.id, 2);
    const openedPath = shell.openPath.mock.calls[0][0];
    expect(openedPath).toContain(path.join('open-files', 'fox-open-'));
    expect(fs.readFileSync(openedPath, 'utf8')).toBe('two');
  });

  test('refuses file types the archive does not accept', () => {
    expect(() => casesService.createDocument({ case_id: caseId, title: 'x', source_path: write('run.exe', 'MZ') })).toThrow(/نوع الملف غير مدعوم/);
  });

  test('refuses document content that does not match its allowed extension', () => {
    expect(() => casesService.createDocument({
      case_id: caseId,
      title: 'ملف مزيف',
      source_path: write('fake.pdf', 'MZ not a PDF'),
    })).toThrow('محتوى الملف لا يطابق نوعه');
  });

  test('rejects a document above the byte limit before reading it into memory', () => {
    const oversized = path.join(mockUserData, 'oversized.txt');
    const fd = fs.openSync(oversized, 'w');
    try {
      fs.writeSync(fd, 'text');
      fs.ftruncateSync(fd, 25 * 1024 * 1024 + 1);
    } finally {
      fs.closeSync(fd);
    }

    expect(() => casesService.createDocument({
      case_id: caseId,
      title: 'ملف كبير',
      source_path: oversized,
    })).toThrow('يجب ألا يتجاوز حجم الملف 25 ميجابايت');
  });

  test('refuses an empty file and a missing path', () => {
    expect(() => casesService.createDocument({ case_id: caseId, title: 'x', source_path: write('empty.txt', '') })).toThrow(/غير فارغ/);
    expect(() => casesService.createDocument({ case_id: caseId, title: 'x', source_path: '' })).toThrow(/اختر ملفًا/);
  });

  test('refuses bad ids and unknown versions', async () => {
    expect(() => casesService.getDocumentVersions('abc')).toThrow(/معرف المستند غير صالح/);
    expect(() => casesService.getDocumentVersions(99999)).toThrow(/المستند غير موجود/);
    await expect(casesService.openDocument(doc.id, 99)).rejects.toThrow(/نسخة المستند غير موجودة/);
    expect(() => casesService.restoreDocumentVersion(doc.id, 99, userId)).toThrow(/نسخة المستند غير موجودة/);
  });

  test('deleting removes the record and every archived file', () => {
    const files = casesService.getDocumentVersions(doc.id).map((v) => v.file_path);
    casesService.deleteDocument(doc.id);
    expect(casesService.getDocumentsByCaseId(caseId)).toHaveLength(0);
    files.forEach((f) => expect(fs.existsSync(f)).toBe(false));
    expect(() => casesService.deleteDocument(doc.id)).toThrow(/المستند غير موجود/);
  });
});
