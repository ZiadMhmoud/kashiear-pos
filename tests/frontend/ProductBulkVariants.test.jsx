import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import { ProductDetailsDialog } from '../../src/components/products/ProductDialogs.jsx';

const product = {
  id: 7, name: 'تيشيرت', categoryName: 'رجالي',
  variants: [{ id: 1, size: 'M', color: 'أسود', selling_price: 300, stock_quantity: 4, sku: 'P7-V1-M', barcode: 'P7-V1-M', attributes: [] }],
};

function renderDialog(overrides = {}) {
  const props = {
    product, code: 'P7', emoji: '👕', attributes: [{ id: 1, attribute_key: 'size' }, { id: 2, attribute_key: 'color' }], categories: [], quantityLabel: 'قطعة', onClose: vi.fn(),
    access: { canEdit: true, canCreate: true, canDelete: true, canAdjustStock: true },
    onEditProduct: vi.fn(), onAddVariant: vi.fn(), onAddVariantsBulk: vi.fn().mockResolvedValue({ created: 5, skipped: 1 }),
    onEditVariant: vi.fn(), onDeleteVariant: vi.fn(), onPrintBarcode: vi.fn(), onPrintPriceTag: vi.fn(), onOpenUnits: vi.fn(),
    ...overrides,
  };
  render(<ProductDetailsDialog {...props} />);
  return props;
}

describe('restaurant: no clothing or label inputs', () => {
  it('shows no sizes/colors bulk button and no label controls when the sector has none', () => {
    renderDialog({ attributes: [], showLabels: false });
    expect(screen.queryByRole('button', { name: /مقاسات وألوان دفعة واحدة/ })).toBeNull();
    expect(screen.queryByLabelText(/عدد الملصقات/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'طباعة باركود' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'طباعة بطاقة سعر' })).toBeNull();
  });
});

describe('clothing: sizes and colors in one go, labels per piece', () => {
  it('sends every size and color with the price and stock, and tells how many were made', async () => {
    const props = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /مقاسات وألوان دفعة واحدة/ }));
    const form = screen.getByRole('form', { name: 'مقاسات وألوان دفعة واحدة' });
    fireEvent.change(within(form).getByLabelText(/المقاسات/), { target: { value: 'S, M, L' } });
    fireEvent.change(within(form).getByLabelText(/الألوان/), { target: { value: 'أسود، أبيض' } });
    expect(within(form).getByText(/هيتعمل 6 خيار/)).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText(/سعر البيع/), { target: { value: '300' } });
    fireEvent.change(within(form).getByLabelText(/رصيد افتتاحي/), { target: { value: '5' } });
    fireEvent.submit(form);

    await waitFor(() => expect(props.onAddVariantsBulk).toHaveBeenCalledWith(7, {
      sizes: ['S', 'M', 'L'], colors: ['أسود', 'أبيض'], sellingPrice: 300, stockQuantity: 5,
    }));
    expect(await screen.findByText(/اتضاف 5 خيار \(1 كانوا موجودين\)/)).toBeInTheDocument();
  });

  it('will not submit with no size and no color', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /مقاسات وألوان دفعة واحدة/ }));
    const form = screen.getByRole('form', { name: 'مقاسات وألوان دفعة واحدة' });
    expect(within(form).getByRole('button', { name: 'إنشاء الخيارات' })).toBeDisabled();
  });

  it('prints the number of labels typed, capped to 1..500', () => {
    const props = renderDialog();
    const copies = screen.getByLabelText(/عدد الملصقات/);
    fireEvent.change(copies, { target: { value: '24' } });
    fireEvent.click(screen.getByRole('button', { name: 'طباعة باركود' }));
    expect(props.onPrintBarcode).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 24);
    fireEvent.change(copies, { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'طباعة بطاقة سعر' }));
    expect(props.onPrintPriceTag).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 500);
    fireEvent.change(copies, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'طباعة باركود' }));
    expect(props.onPrintBarcode).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1 }), 1);
  });
});
