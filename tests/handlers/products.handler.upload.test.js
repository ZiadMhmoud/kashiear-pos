const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mockUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'product-image-upload-'));
const mockHandlers = new Map();
const mockDialog = { showOpenDialog: jest.fn() };

jest.mock('electron', () => ({
  app: { getPath: () => mockUserData },
  dialog: mockDialog,
}));
jest.mock('../../electron/services/products.service', () => ({}));
jest.mock('../../electron/services/productEditUnlock.service', () => ({}));
jest.mock('../../electron/services/auth.service', () => ({}));
jest.mock('../../electron/services/categories.service', () => ({}));
jest.mock('../../electron/handlers/safeHandle', () => ({
  safeHandle: jest.fn((channel, schemaOrHandler, maybeHandler) => (
    mockHandlers.set(channel, typeof maybeHandler === 'function' ? maybeHandler : schemaOrHandler)
  )),
}));
jest.mock('../../electron/validators/schema', () => ({}));

const { registerProductHandlers } = require('../../electron/handlers/products.handler');

describe('product image upload validation', () => {
  const selectImage = () => mockHandlers.get('products:selectImage')({});

  beforeEach(() => {
    mockHandlers.clear();
    mockDialog.showOpenDialog.mockReset();
    registerProductHandlers();
  });

  afterAll(() => fs.rmSync(mockUserData, { recursive: true, force: true }));

  test('rejects a file with an image extension but non-image content', async () => {
    const sourcePath = path.join(mockUserData, 'fake.png');
    fs.writeFileSync(sourcePath, 'not a PNG');
    mockDialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [sourcePath] });

    await expect(selectImage()).rejects.toThrow('محتوى الملف لا يطابق نوعه');
  });

  test('rejects images exceeding the actual byte-size limit', async () => {
    const sourcePath = path.join(mockUserData, 'large.png');
    fs.writeFileSync(sourcePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    fs.truncateSync(sourcePath, 5 * 1024 * 1024 + 1);
    mockDialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [sourcePath] });

    await expect(selectImage()).rejects.toThrow('حجم الملف يتجاوز الحد المسموح به');
  });

  test('copies valid image bytes to the managed image directory', async () => {
    const source = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const sourcePath = path.join(mockUserData, 'valid.png');
    fs.writeFileSync(sourcePath, source);
    mockDialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [sourcePath] });

    const storedPath = await selectImage();

    expect(storedPath).toContain(path.join('images'));
    expect(fs.readFileSync(storedPath)).toEqual(source);
  });
});
