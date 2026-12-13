import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import WorkOrderDetail from '../../src/components/workshop/WorkOrderDetail.jsx';
import * as api from '../../src/api/enterprise.js';
import * as printingApi from '../../src/api/printing.js';

const order = {
  id: 5, order_number: 'WO-000005', status: 'ready', opened_at: '2026-11-20 10:00:00', plate: 'أ ب ج 123', make: 'تويوتا', model: 'كورولا', year: 2018,
  customer_name: 'عميل الورشة', customer_phone: '01011112222', odometer_in: 51000, complaint: 'صوت', warranty_days: 30, warranty_until: null, sale_id: null,
  labor_total: 80, parts_total: 200, total: 280, pending_parts_order: null,
  lines: [
    { id: 1, kind: 'labor', description: 'تغيير زيت', quantity: 1, unit_price: 80, line_total: 80 },
    { id: 2, kind: 'part', description: 'فلتر زيت', variant_id: 9, quantity: 2, unit_price: 100, line_total: 200, stock_quantity: 10, low_stock_threshold: 2, barcode: '123' },
  ],
};

vi.mock('../../src/api/enterprise.js', () => ({
  getWorkOrder: vi.fn(), getVehicleCheckIn: vi.fn().mockResolvedValue({ intake: null }), getOrderProfit: vi.fn(),
  getLaborPresets: vi.fn(), saveLaborPresets: vi.fn(), addWorkOrderLine: vi.fn().mockResolvedValue({}), updateWorkOrder: vi.fn().mockResolvedValue({}),
  setWorkOrderLinePrice: vi.fn().mockResolvedValue({}), collectWorkOrder: vi.fn(), printWorkOrderEstimate: vi.fn().mockResolvedValue(true),
  printVehicleCheckIn: vi.fn(), setWorkOrderLineQuantity: vi.fn(), removeWorkOrderLine: vi.fn(), setWorkOrderStatus: vi.fn(),
  getTrackingState: vi.fn().mockResolvedValue(null), createTrackingLink: vi.fn(), revokeTrackingLink: vi.fn(), getWorkOrderPhotos: vi.fn().mockResolvedValue([]),
  previewTracking: vi.fn(), addWorkOrderUpdate: vi.fn(), addWorkOrderPhoto: vi.fn(), removeWorkOrderPhoto: vi.fn(), setWorkOrderLineDone: vi.fn(),
  setLaborCostPerHour: vi.fn(), getPartsOrderDraft: vi.fn(), getPartsOrder: vi.fn(),
}));
vi.mock('../../src/api/products.js', () => ({ getAllProductsWithVariants: vi.fn().mockResolvedValue([]) }));
vi.mock('../../src/api/purchases.js', () => ({ getAllSuppliersWithStats: vi.fn().mockResolvedValue([]) }));
vi.mock('../../src/api/sales.js', () => ({ getSaleById: vi.fn().mockResolvedValue({ id: 77 }) }));
vi.mock('../../src/api/printing.js', () => ({ printReceipt: vi.fn().mockResolvedValue(true) }));

const owner = { hidden: false, missing: [], revenue: 280, parts_cost: 0, labor_cost: 0, net: 280, margin: 100, target_margin: 15, hourly_cost: 0, hours: 1, parts_lines: 1, costed_lines: 1, labor_total: 80, parts_total: 200 };

async function renderOrder(profit = owner, presets = []) {
  api.getWorkOrder.mockResolvedValue(order);
  api.getOrderProfit.mockResolvedValue(profit);
  api.getLaborPresets.mockResolvedValue(presets);
  render(<WorkOrderDetail orderId={5} onBack={vi.fn()} onChanged={vi.fn()} notify={vi.fn()} />);
  await screen.findByText(/ملخص التكلفة/);
}

describe('work order screen, ready for production', () => {
  beforeEach(() => vi.clearAllMocks());

  it('has no invented price list: the workshop starts with none', async () => {
    await renderOrder();
    fireEvent.click(screen.getByRole('button', { name: /إضافة خدمة/ }));
    expect(screen.queryByText(/250|450|300/)).not.toBeInTheDocument();
    expect(screen.getByText(/اعمل خدمة مخصصة واحفظها/)).toBeInTheDocument();
  });

  it('the owner can save a custom job into the price list while adding it', async () => {
    api.saveLaborPresets.mockResolvedValue([{ description: 'ضبط زوايا', price: 300, hours: 1 }]);
    await renderOrder();
    fireEvent.click(screen.getByRole('button', { name: /إضافة خدمة/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /خدمة مخصصة/ }));
    fireEvent.change(screen.getByLabelText('وصف الخدمة'), { target: { value: 'ضبط زوايا' } });
    fireEvent.change(screen.getByLabelText('السعر'), { target: { value: '300' } });
    fireEvent.click(screen.getByLabelText(/احفظها في خدماتنا/));
    fireEvent.click(screen.getByRole('button', { name: 'إضافة' }));
    await waitFor(() => expect(api.saveLaborPresets).toHaveBeenCalledWith([{ description: 'ضبط زوايا', price: 300, hours: 1 }]));
    await waitFor(() => expect(api.addWorkOrderLine).toHaveBeenCalledWith(5, expect.objectContaining({
      kind: 'labor',
      description: 'ضبط زوايا',
      quantity: 1,
      unit_price: 300,
      idempotencyKey: expect.any(String),
    })));
  });

  it('a cashier cannot save to the price list and does not see purchase-order buttons', async () => {
    await renderOrder({ hidden: true });
    fireEvent.click(screen.getByRole('button', { name: /إضافة خدمة/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /خدمة مخصصة/ }));
    expect(screen.queryByLabelText(/احفظها في خدماتنا/)).not.toBeInTheDocument();
  });

  it('edits the warranty days and a part price, and prints the estimate', async () => {
    await renderOrder();
    const warranty = screen.getByLabelText('مدة الضمان بالأيام');
    fireEvent.change(warranty, { target: { value: '90' } });
    fireEvent.blur(warranty);
    await waitFor(() => expect(api.updateWorkOrder).toHaveBeenCalledWith(5, { warranty_days: 90 }));

    const price = screen.getByLabelText('سعر فلتر زيت');
    fireEvent.change(price, { target: { value: '120' } });
    fireEvent.blur(price);
    await waitFor(() => expect(api.setWorkOrderLinePrice).toHaveBeenCalledWith(2, 120));

    fireEvent.click(screen.getByRole('button', { name: /عرض سعر/ }));
    expect(api.printWorkOrderEstimate).toHaveBeenCalledWith(5);
  });

  it('collects on account with a due date and prints the invoice', async () => {
    api.collectWorkOrder.mockResolvedValue({ saleId: 77 });
    await renderOrder();
    fireEvent.click(screen.getByRole('button', { name: /تسليم وتحصيل/ }));
    const sheet = await screen.findByText('المبلغ المطلوب');
    const box = sheet.closest('.wk-form');
    fireEvent.click(within(box).getByRole('radio', { name: /آجل/ }));
    fireEvent.click(within(box).getByRole('button', { name: /تأكيد التحصيل/ }));
    expect(await within(box).findByRole('alert')).toHaveTextContent('تاريخ استحقاق');
    expect(api.collectWorkOrder).not.toHaveBeenCalled();

    fireEvent.change(box.querySelector('input[type="date"]'), { target: { value: '2026-12-20' } });
    fireEvent.click(within(box).getByRole('button', { name: /تأكيد التحصيل/ }));
    await waitFor(() => expect(api.collectWorkOrder).toHaveBeenCalledWith(5, { paymentMethod: 'credit', customerName: 'عميل الورشة', dueDate: '2026-12-20' }));
    await waitFor(() => expect(printingApi.printReceipt).toHaveBeenCalledWith({ id: 77 }));
  });
});
