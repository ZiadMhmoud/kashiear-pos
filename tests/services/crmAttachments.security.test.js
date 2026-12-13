const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-att-'));
jest.mock('electron', () => ({
  app: { getPath: () => mockRoot },
  shell: { openPath: jest.fn(async () => '') },
}));
jest.mock('../../electron/repositories/crmAdvanced.repository', () => ({
  recordExists: () => true,
  saveAttachment: jest.fn(() => 1),
  getAttachmentById: jest.fn(),
}));

const {
  addAttachment,
  openAttachment,
  migratePlaintextAttachments,
} = require('../../electron/services/crmAttachments.service');
const crmRepo = require('../../electron/repositories/crmAdvanced.repository');
const { shell } = require('electron');
const { getPermissionForChannel } = require('../../electron/security/permissions');

const write = (name, bytes) => {
  const file = path.join(mockRoot, name);
  fs.writeFileSync(file, bytes);
  return file;
};

afterAll(() => fs.rmSync(mockRoot, { recursive: true, force: true }));

describe('crm attachments content check', () => {
  beforeEach(() => {
    crmRepo.saveAttachment.mockClear();
    crmRepo.getAttachmentById.mockReset();
    shell.openPath.mockClear();
  });

  test('rejects an exe renamed to .pdf', () => {
    const file = write('fake.pdf', Buffer.from('MZ\x90\x00 not a pdf'));
    expect(() => addAttachment('lead', 1, file, 1)).toThrow('محتوى الملف لا يطابق نوعه');
  });

  test('rejects binary data named .txt', () => {
    const file = write('bin.txt', Buffer.from([0x68, 0x69, 0x00, 0x01]));
    expect(() => addAttachment('lead', 1, file, 1)).toThrow('محتوى الملف لا يطابق نوعه');
  });

  test('accepts a real pdf header and plain text', () => {
    expect(addAttachment('lead', 1, write('ok.pdf', Buffer.from('%PDF-1.7 body')), 1)).toBe(1);
    expect(addAttachment('lead', 1, write('ok.txt', 'hello'), 1)).toBe(1);
  });

  test('encrypts stored files and opens only a private plaintext copy', async () => {
    const source = Buffer.from('private CRM attachment');
    addAttachment('lead', 1, write('private.txt', source), 1);
    const saved = crmRepo.saveAttachment.mock.calls[0][0];
    const stored = fs.readFileSync(saved.file_path);
    expect(stored.includes(source)).toBe(false);

    crmRepo.getAttachmentById.mockReturnValue({ file_path: saved.file_path });
    await openAttachment(1);

    const openedPath = shell.openPath.mock.calls[0][0];
    expect(openedPath).toContain(path.join('open-files', 'fox-open-'));
    expect(fs.readFileSync(openedPath)).toEqual(source);
    expect(fs.readFileSync(saved.file_path)).toEqual(stored);
  });

  test('encrypts legacy plaintext CRM attachments before opening them', async () => {
    const source = Buffer.from('legacy private attachment');
    const storage = path.join(mockRoot, 'crm-attachments');
    fs.mkdirSync(storage, { recursive: true });
    const legacyPath = path.join(storage, 'legacy.txt');
    fs.writeFileSync(legacyPath, source);

    expect(migratePlaintextAttachments()).toBe(1);
    expect(fs.readFileSync(legacyPath).includes(source)).toBe(false);
    crmRepo.getAttachmentById.mockReturnValue({ file_path: legacyPath });
    await openAttachment(1);

    expect(fs.readFileSync(shell.openPath.mock.calls[0][0])).toEqual(source);
  });
});

describe('crm export permission', () => {
  test('bulk export needs reports.export, not just customers.view', () => {
    expect(getPermissionForChannel('crm:exportRecords', [])).toBe('reports.export');
    expect(getPermissionForChannel('crm:getLeads', [])).toBe('customers.view');
  });
});
