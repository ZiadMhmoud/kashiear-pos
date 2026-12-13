import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import SplitBillModal from '../../src/components/pos/SplitBillModal.jsx';

const tab = {
  id: 3, table_name: 'طاولة 4', paid_total: 80,
  items: [
    { id: 1, product_name: 'برجر', quantity: 1, unit_price: 80, paid_sale_id: 9 },
    { id: 2, product_name: 'شاي', quantity: 2, unit_price: 15, paid_sale_id: null },
    { id: 3, product_name: 'عصير', quantity: 1, unit_price: 25, paid_sale_id: null },
  ],
};

describe('SplitBillModal', () => {
  test('lists only unpaid lines and shows what was already paid', () => {
    render(<SplitBillModal tab={tab} onPay={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByText(/برجر/)).not.toBeInTheDocument();
    expect(screen.getByText(/2 × شاي/)).toBeInTheDocument();
    expect(screen.getByText('اتدفع قبل كده: 80.00 ج.م')).toBeInTheDocument();
  });

  test('pay is off until a line is picked, then pays the picked lines with their total', () => {
    const onPay = vi.fn();
    render(<SplitBillModal tab={tab} onPay={onPay} onClose={vi.fn()} />);
    const pay = screen.getByRole('button', { name: /ادفع المختار/ });
    expect(pay).toBeDisabled();
    fireEvent.click(screen.getByText(/2 × شاي/));
    expect(screen.getByRole('button', { name: 'ادفع المختار — 30.00 ج.م' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /ادفع المختار/ }));
    expect(onPay).toHaveBeenCalledWith([2]);
  });

  test('a picked line can be unpicked, and select-all picks every unpaid line', () => {
    const onPay = vi.fn();
    render(<SplitBillModal tab={tab} onPay={onPay} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText(/2 × شاي/));
    fireEvent.click(screen.getByText(/2 × شاي/));
    expect(screen.getByRole('button', { name: /ادفع المختار/ })).toBeDisabled();
    fireEvent.click(screen.getByText('اختار الكل'));
    expect(screen.getByRole('button', { name: 'ادفع المختار — 55.00 ج.م' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /ادفع المختار/ }));
    expect(onPay).toHaveBeenCalledWith([2, 3]);
  });

  test('renders nothing without a check and closes from the X', () => {
    const { container, rerender } = render(<SplitBillModal tab={null} onPay={vi.fn()} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    const onClose = vi.fn();
    rerender(<SplitBillModal tab={tab} onPay={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'إغلاق' }));
    expect(onClose).toHaveBeenCalled();
  });
});
