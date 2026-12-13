import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import LicenseLockScreen from '../../src/components/LicenseLockScreen.jsx';

const previewLockedData = vi.fn();
const exportLockedTable = vi.fn();
const exportAllData = vi.fn();
const releaseDataPreview = vi.fn();

previewLockedData.isAvailable = () => true;
exportLockedTable.isAvailable = () => true;
exportAllData.isAvailable = () => true;
releaseDataPreview.isAvailable = () => true;

vi.mock('../../src/api/license.js', () => ({
  activateSoftware: Object.assign(vi.fn(), { isAvailable: () => true }),
  previewLockedData: Object.assign((...a) => previewLockedData(...a), { isAvailable: () => true }),
  exportLockedTable: Object.assign((...a) => exportLockedTable(...a), { isAvailable: () => true }),
  exportAllData: Object.assign((...a) => exportAllData(...a), { isAvailable: () => true }),
  releaseDataPreview: Object.assign((...a) => releaseDataPreview(...a), { isAvailable: () => true }),
}));

describe('LicenseLockScreen data browser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    releaseDataPreview.mockResolvedValue({ ok: true });
  });

  test('opens data browser after 30-day trial expiry, switches tables, exports, and closes', async () => {
    previewLockedData
      .mockResolvedValueOnce({
        viewerToken: 'vt-1',
        tables: [
          { name: 'customers', columns: ['id', 'name'], rowCount: 1 },
          { name: 'products', columns: ['id', 'name', 'price'], rowCount: 1 },
        ],
        activeTable: 'customers',
        preview: {
          table: 'customers',
          columns: ['id', 'name'],
          rows: [{ id: 1, name: 'عميل التجربة' }],
          totalRows: 1,
          filteredRows: 1,
          page: 1,
          pageSize: 50,
          totalPages: 1,
        },
      })
      .mockResolvedValueOnce({
        viewerToken: 'vt-1',
        tables: [
          { name: 'customers', columns: ['id', 'name'], rowCount: 1 },
          { name: 'products', columns: ['id', 'name', 'price'], rowCount: 1 },
        ],
        activeTable: 'products',
        preview: {
          table: 'products',
          columns: ['id', 'name', 'price'],
          rows: [{ id: 10, name: 'منتج أ', price: 120 }],
          totalRows: 1,
          filteredRows: 1,
          page: 1,
          pageSize: 50,
          totalPages: 1,
        },
      });
    exportLockedTable.mockResolvedValue({ canceled: false, path: 'D:/exports/products.xlsx' });
    exportAllData.mockResolvedValue({ canceled: false, path: 'D:/exports/all.xlsx' });

    render(<LicenseLockScreen hwid="ABCD1234" onActivateSuccess={() => {}} />);

    fireEvent.change(screen.getByLabelText('اسم مستخدم المدير'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText('كلمة مرور المدير'), { target: { value: 'pass123' } });
    fireEvent.click(screen.getByRole('button', { name: /استعراض البيانات وأخذ نسخة/ }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('عميل التجربة')).toBeInTheDocument();
    expect(previewLockedData).toHaveBeenCalledWith({ username: 'admin', password: 'pass123' });

    fireEvent.click(screen.getByRole('button', { name: /المنتجات والأصناف/ }));
    expect(await screen.findByText('منتج أ')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /تصدير هذا الجدول/ }));
    expect(await screen.findByText(/D:\/exports\/products\.xlsx/)).toBeInTheDocument();
    expect(exportLockedTable).toHaveBeenCalledWith({ viewerToken: 'vt-1', table: 'products' });

    fireEvent.click(screen.getByRole('button', { name: /تصدير كل البيانات \(Excel\)/ }));
    expect(await screen.findByText(/D:\/exports\/all\.xlsx/)).toBeInTheDocument();
    expect(exportAllData).toHaveBeenCalledWith({ viewerToken: 'vt-1' });

    fireEvent.click(screen.getByRole('button', { name: /العودة لشاشة التفعيل/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(releaseDataPreview).toHaveBeenCalledWith('vt-1');
  });

  test('still keeps data export & preview accessible when verificationError is shown', () => {
    render(
      <LicenseLockScreen
        hwid="ABCD1234"
        error="انتهت مدة العمل بدون إنترنت (10 أيام)"
        onRetry={() => {}}
        onActivateSuccess={() => {}}
      />
    );

    expect(screen.getByRole('button', { name: /استعراض البيانات وأخذ نسخة/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تصدير Excel مباشر/ })).toBeInTheDocument();
  });
});
