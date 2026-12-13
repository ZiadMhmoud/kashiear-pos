import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import DeliveryInboxPage from '../../src/pages/DeliveryInboxPage.jsx';
import * as deliveryApi from '../../src/api/delivery.js';

vi.mock('../../src/api/delivery.js', () => ({
  getDeliveryOrders: vi.fn(),
  getDeliveryInbox: vi.fn(),
  updateDeliveryOrderDetails: vi.fn().mockResolvedValue({}),
  acceptDeliveryOrder: vi.fn().mockResolvedValue({ sale: { saleId: 1 } }),
  rejectDeliveryOrder: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../src/api/products.js', () => ({
  getAllProductsWithVariants: vi.fn().mockResolvedValue([{ id: 1, name: 'برجر', variants: [{ id: 7, name: 'دبل' }] }]),
}));

const matched = {
  id: 1, source: 'talabat', external_id: 'T-100', customer_name: 'منى', phone: '01012345678', address: 'شارع التحرير',
  notes: 'من غير بصل', app_total: 150, status: 'new', items: [{ name: 'برجر', quantity: 2, variant_id: 7 }],
};
const unmatched = {
  id: 2, source: 'elmenus', external_id: 'E-5', customer_name: '', phone: '', address: '', notes: '', app_total: null, status: 'new',
  items: [{ name: 'صنف مجهول', quantity: 1, variant_id: null }],
};

describe('DeliveryInboxPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deliveryApi.getDeliveryOrders.mockResolvedValue([matched, unmatched]);
  });

  test('shows waiting orders with their source, items and a count', async () => {
    render(<DeliveryInboxPage />);
    expect(await screen.findByText('طلبات #T-100')).toBeInTheDocument();
    expect(screen.getByText(/2 × برجر/)).toBeInTheDocument();
    expect(screen.getByText(/غير مربوط بالمنيو/)).toBeInTheDocument();
    expect(screen.getByText('2 طلب جديد في الانتظار')).toBeInTheDocument();
  });

  test('accepting saves the details then accepts with the chosen mapping', async () => {
    render(<DeliveryInboxPage />);
    await screen.findByText('طلبات #T-100');
    fireEvent.click(screen.getAllByText('قبول')[0]);
    fireEvent.click(await screen.findByText('قبول وإرسال للمطبخ'));
    await waitFor(() => expect(deliveryApi.acceptDeliveryOrder).toHaveBeenCalledWith({ id: 1, mappings: {} }));
    expect(deliveryApi.updateDeliveryOrderDetails).toHaveBeenCalledWith({
      id: 1, data: { name: 'منى', phone: '01012345678', address: 'شارع التحرير' },
    });
  });

  test('an unmatched line has to be linked to a menu item before accepting', async () => {
    render(<DeliveryInboxPage />);
    await screen.findByText('إلمنيو #E-5');
    fireEvent.click(screen.getAllByText('قبول')[1]);
    const select = await screen.findByLabelText(/اربط "صنف مجهول"/);
    await waitFor(() => expect(screen.getByRole('option', { name: 'برجر - دبل' })).toBeInTheDocument());
    fireEvent.change(select, { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('الموبايل'), { target: { value: '01199998888' } });
    fireEvent.change(screen.getByLabelText('العنوان'), { target: { value: 'المعادي' } });
    fireEvent.click(screen.getByText('قبول وإرسال للمطبخ'));
    await waitFor(() => expect(deliveryApi.acceptDeliveryOrder).toHaveBeenCalledWith({ id: 2, mappings: { 0: '7' } }));
  });

  test('rejecting sends the reason', async () => {
    render(<DeliveryInboxPage />);
    await screen.findByText('طلبات #T-100');
    fireEvent.click(screen.getAllByText('رفض')[0]);
    fireEvent.change(await screen.findByLabelText('سبب الرفض'), { target: { value: 'الصنف خلص' } });
    fireEvent.click(screen.getByText('تأكيد الرفض'));
    await waitFor(() => expect(deliveryApi.rejectDeliveryOrder).toHaveBeenCalledWith({ id: 1, reason: 'الصنف خلص' }));
  });

  test('a failed accept shows the error and keeps the order', async () => {
    deliveryApi.acceptDeliveryOrder.mockRejectedValueOnce(new Error('اربط الصنف'));
    render(<DeliveryInboxPage />);
    await screen.findByText('طلبات #T-100');
    fireEvent.click(screen.getAllByText('قبول')[0]);
    fireEvent.click(await screen.findByText('قبول وإرسال للمطبخ'));
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('اربط الصنف');
  });
});
