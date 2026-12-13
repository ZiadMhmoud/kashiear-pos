import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import WastePage from '../../src/pages/WastePage.jsx';
import * as tablesApi from '../../src/api/tables.js';

vi.mock('../../src/api/tables.js', () => ({ getWasteReasons: vi.fn(), recordWaste: vi.fn(), getWasteReport: vi.fn() }));
vi.mock('../../src/api/products.js', () => ({
  getAllProductsWithVariants: vi.fn().mockResolvedValue([
    { id: 1, name: 'برجر', variants: [{ id: 11, name: 'دبل' }] },
    { id: 2, name: 'عصير', variants: [{ id: 22, name: 'مانجو' }] },
  ]),
}));

const reasons = [{ key: 'spoiled', label: 'تالف / فاسد' }, { key: 'other', label: 'أخرى' }];
const report = {
  range: { startDate: '2026-11-04', endDate: '2026-12-03' },
  summary: { entries: 2, cost: 87, pctOfSales: 4.5 },
  byReason: [{ reason: 'spoiled', label: 'تالف / فاسد', entries: 2, cost: 87 }],
  byItem: [{ variantId: 11, name: 'برجر - دبل', quantity: 2, cost: 87 }],
  entries: [{ id: 1, name: 'برجر - دبل', quantity: 2, cost: 87, reasonLabel: 'تالف / فاسد', notes: 'التلاجة فصلت', userName: 'admin', createdAt: '2026-12-03 10:00:00' }],
};

describe('WastePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tablesApi.getWasteReasons.mockResolvedValue(reasons);
    tablesApi.getWasteReport.mockResolvedValue(report);
    tablesApi.recordWaste.mockResolvedValue({ id: 5, cost: 44 });
  });

  test('shows the summary, the breakdowns and the latest entries', async () => {
    render(<WastePage />);
    const kpi = (await screen.findByText('تكلفة الهالك')).closest('section');
    expect(kpi).toHaveTextContent('87');
    expect(screen.getByText('4.5%')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'توزيع التكلفة حسب السبب' })).toBeInTheDocument();
    expect(screen.getAllByText('تالف / فاسد').length).toBeGreaterThan(0);
    expect(screen.getByText(/التلاجة فصلت/)).toBeInTheDocument();
  });

  test('logging waste sends the picked item, quantity, reason and note, then refreshes the report', async () => {
    render(<WastePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عصير - مانجو' }));
    fireEvent.change(screen.getByLabelText('الكمية'), { target: { value: '2.5' } });
    fireEvent.change(screen.getByLabelText('ملاحظات'), { target: { value: 'وقع' } });
    fireEvent.click(screen.getByRole('button', { name: 'سجّل الهالك' }));
    await waitFor(() => expect(tablesApi.recordWaste).toHaveBeenCalledWith({ variantId: 22, quantity: 2.5, reason: 'spoiled', notes: 'وقع' }));
    expect(await screen.findByRole('status')).toHaveTextContent('تكلفته 44');
    await waitFor(() => expect(tablesApi.getWasteReport).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('الكمية')).toHaveValue(1);
  });

  test('the item search narrows the list', async () => {
    render(<WastePage />);
    await screen.findByRole('button', { name: 'برجر - دبل' });
    fireEvent.change(screen.getByPlaceholderText('ابحث باسم الصنف'), { target: { value: 'عصير' } });
    expect(screen.queryByRole('button', { name: 'برجر - دبل' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'عصير - مانجو' })).toBeInTheDocument();
  });

  test('a refused entry shows the reason and keeps what was typed', async () => {
    tablesApi.recordWaste.mockRejectedValueOnce(new Error('لا توجد كمية كافية في المخزن لتنفيذ الحركة'));
    render(<WastePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'برجر - دبل' }));
    fireEvent.change(screen.getByLabelText('الكمية'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'سجّل الهالك' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('لا توجد كمية كافية');
    expect(screen.getByLabelText('الكمية')).toHaveValue(500);
  });

  test('someone who is not the owner can log waste but sees no report', async () => {
    tablesApi.getWasteReport.mockRejectedValue(new Error('denied'));
    render(<WastePage />);
    expect(await screen.findByText(/بيظهر للمالك بس/)).toBeInTheDocument();
    expect(screen.getByText('سجّل الهالك')).toBeInTheDocument();
    expect(screen.queryByText('حسب السبب')).not.toBeInTheDocument();
  });
});
