import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import DeliveryInboxPage, { timeAgo } from '../../src/pages/DeliveryInboxPage.jsx';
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
  id: 1, source: 'whatsapp', external_id: 'T-100', customer_name: 'منى', phone: '01012345678', address: 'شارع التحرير',
  notes: 'من غير بصل', app_total: 150, delivery_fee: 20, payment_method: 'cash', status: 'new',
  received_at: '2026-12-13 09:00:00', items: [{ name: 'برجر', quantity: 2, variant_id: 7, price: 65 }],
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
    expect(await screen.findByText('#T-100')).toBeInTheDocument();
    expect(screen.getByText('2×')).toBeInTheDocument();
    expect(screen.getByText(/غير مربوط بالمنيو/)).toBeInTheDocument();
    expect(screen.getByText('عندك 2 طلب جديد مستني ردّك')).toBeInTheDocument();
    expect(screen.getByText('واتساب')).toBeInTheDocument();
  });

  test('a card shows the line total, the delivery fee, the order total and how it is paid', async () => {
    render(<DeliveryInboxPage />);
    expect(await screen.findByText('130 ج.م')).toBeInTheDocument(); // 2 × 65
    expect(screen.getByText('رسوم التوصيل')).toBeInTheDocument();
    expect(screen.getByText('20 ج.م')).toBeInTheDocument();
    expect(screen.getByText('150 ج.م')).toBeInTheDocument();
    expect(screen.getByText('كاش عند الاستلام')).toBeInTheDocument();
    expect(screen.getByText('ملاحظة: من غير بصل')).toBeInTheDocument();
  });

  test('timeAgo reads the UTC stamp SQLite stores and says it in Egyptian Arabic', () => {
    const at = (min) => timeAgo('2026-12-13 09:00:00', Date.parse('2026-12-13T09:00:00Z') + min * 60_000);
    expect(at(0)).toBe('دلوقتي');
    expect(at(1)).toBe('من دقيقة');
    expect(at(2)).toBe('من دقيقتين');
    expect(at(6)).toBe('من 6 دقايق');
    expect(at(11)).toBe('من 11 دقيقة');
    expect(at(60)).toBe('من ساعة');
    expect(at(180)).toBe('من 3 ساعات');
    expect(at(60 * 48)).toBe('من يومين');
    expect(timeAgo(null)).toBe('');
  });

  test('accepting saves the details then accepts with the chosen mapping', async () => {
    render(<DeliveryInboxPage />);
    await screen.findByText('#T-100');
    fireEvent.click(screen.getAllByText('قبول الطلب')[0]);
    fireEvent.click(await screen.findByText('قبول وإرسال للمطبخ'));
    await waitFor(() => expect(deliveryApi.acceptDeliveryOrder).toHaveBeenCalledWith({ id: 1, mappings: {} }));
    expect(deliveryApi.updateDeliveryOrderDetails).toHaveBeenCalledWith({
      id: 1, data: { name: 'منى', phone: '01012345678', address: 'شارع التحرير' },
    });
  });

  test('an unmatched line has to be linked to a menu item before accepting', async () => {
    render(<DeliveryInboxPage />);
    await screen.findByText('#E-5');
    fireEvent.click(screen.getAllByText('قبول الطلب')[1]);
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
    await screen.findByText('#T-100');
    fireEvent.click(screen.getAllByText('رفض')[0]);
    fireEvent.change(await screen.findByLabelText('سبب الرفض'), { target: { value: 'الصنف خلص' } });
    fireEvent.click(screen.getByText('تأكيد الرفض'));
    await waitFor(() => expect(deliveryApi.rejectDeliveryOrder).toHaveBeenCalledWith({ id: 1, reason: 'الصنف خلص' }));
  });

  test('a failed accept shows the error and keeps the order', async () => {
    deliveryApi.acceptDeliveryOrder.mockRejectedValueOnce(new Error('اربط الصنف'));
    render(<DeliveryInboxPage />);
    await screen.findByText('#T-100');
    fireEvent.click(screen.getAllByText('قبول الطلب')[0]);
    fireEvent.click(await screen.findByText('قبول وإرسال للمطبخ'));
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('اربط الصنف');
  });
});
