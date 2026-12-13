import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import MenuPage from '../../src/pages/MenuPage.jsx';
import useProducts from '../../src/hooks/useProducts.js';
import * as tablesApi from '../../src/api/tables.js';

vi.mock('../../src/hooks/useProducts.js', () => ({ default: vi.fn() }));
vi.mock('../../src/contexts/UserContext.jsx', () => ({ useUser: () => ({ currentUser: { role: 'admin' } }) }));
vi.mock('../../src/api/tables.js', () => ({ getFoodCostReport: vi.fn(), getRecipe: vi.fn().mockResolvedValue([]), setRecipe: vi.fn() }));
vi.mock('../../src/api/products.js', () => ({
  getAllCategories: vi.fn().mockResolvedValue([{ id: 1, name: 'ساندويتشات' }]),
  selectProductImage: vi.fn(),
}));

const variant = (id, price, hasRecipe, size = null) => ({ id, selling_price: price, has_recipe: hasRecipe ? 1 : 0, size, color: null, barcode: `B${id}`, purchase_price: 0 });
const products = [
  { id: 1, kind: 'menu', name: 'برجر لحم', categoryName: 'ساندويتشات', variants: [variant(11, 120, true)] },
  { id: 2, kind: 'menu', name: 'فراخ مشوية', categoryName: 'مشويات', variants: [variant(12, 95, true)] },
  { id: 3, kind: 'menu', name: 'شاي', categoryName: 'مشروبات', variants: [variant(13, 15, false)] },
  { id: 4, kind: 'stock', name: 'لحمة مفرومة', categoryName: 'خامات', variants: [variant(14, 300, false)] },
  { id: 5, kind: 'menu', name: 'قهوة', categoryName: 'مشروبات', variants: [variant(15, 30, true, 'صغير'), variant(16, 45, false, 'كبير')] },
];
const report = {
  items: [
    { variantId: 11, cost: 54, foodCostPct: 45, hasMissingPrice: false },
    { variantId: 12, cost: 52, foodCostPct: 55, hasMissingPrice: false },
    { variantId: 15, cost: 6, foodCostPct: 20, hasMissingPrice: false },
  ],
};

let hook;
beforeEach(() => {
  vi.clearAllMocks();
  hook = {
    products, loading: false, error: '', refresh: vi.fn().mockResolvedValue(),
    addProduct: vi.fn().mockResolvedValue({ productId: 99, variantId: 990 }),
    addVariant: vi.fn().mockResolvedValue(true),
    editProduct: vi.fn().mockResolvedValue(true),
    editVariant: vi.fn().mockResolvedValue(true),
    removeVariant: vi.fn().mockResolvedValue(true),
    removeProduct: vi.fn(),
  };
  vi.mocked(useProducts).mockReturnValue(hook);
  tablesApi.getFoodCostReport.mockResolvedValue(report);
});

const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('MenuPage', () => {
  it('lists dishes only, with cost and margin from the food-cost report', async () => {
    render(<MenuPage />);
    const rows = await screen.findAllByTestId('dish-row');
    expect(rows).toHaveLength(4);
    expect(screen.queryByText('لحمة مفرومة')).toBeNull();
    expect(await within(rows[0]).findByText('55%')).toBeInTheDocument();
    expect(within(rows[1]).getByText('45%')).toBeInTheDocument();
    expect(within(rows[2]).getByText('من غير وصفة')).toBeInTheDocument();
  });

  it('shows every size under its dish with its own price and recipe state', async () => {
    render(<MenuPage />);
    const rows = await screen.findAllByTestId('dish-row');
    const coffee = rows[3];
    expect(within(coffee).getByText('30 - 45')).toBeInTheDocument();
    expect(within(coffee).getByText('1 من 2 بوصفة')).toBeInTheDocument();
    const sizes = screen.getAllByTestId('size-row');
    expect(sizes).toHaveLength(2);
    expect(within(sizes[0]).getByText('صغير')).toBeInTheDocument();
    expect(await within(sizes[0]).findByText('80%')).toBeInTheDocument();
    expect(within(sizes[1]).getByText('كبير')).toBeInTheDocument();
    expect(within(sizes[1]).getByText('من غير وصفة')).toBeInTheDocument();
  });

  it('filters to dishes with no recipe or a weak margin', async () => {
    render(<MenuPage />);
    await screen.findAllByTestId('dish-row');
    fireEvent.click(screen.getByRole('button', { name: /من غير وصفة/, pressed: false }));
    expect(screen.getAllByTestId('dish-row')).toHaveLength(2); // the tea, and the coffee with one size missing
    fireEvent.click(screen.getByRole('button', { name: /من غير وصفة/, pressed: true }));
    await waitFor(() => expect(screen.getAllByTestId('dish-row')).toHaveLength(4));
    fireEvent.click(await screen.findByRole('button', { name: /هامش أقل من 50%/ }));
    await waitFor(() => expect(screen.getAllByTestId('dish-row')).toHaveLength(1));
    expect(screen.getByText('فراخ مشوية')).toBeInTheDocument(); // 45% margin
  });

  it('adds a one-price dish as a menu item with no barcode, color or stock fields', async () => {
    render(<MenuPage />);
    fireEvent.click(await screen.findByRole('button', { name: /إضافة طبق/ }));
    expect(screen.queryByLabelText(/الباركود|اللون|رصيد/)).toBeNull();
    fill(/^اسم الطبق/, 'كشري');
    fill('سعر البيع', '45');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الطبق' }));
    await waitFor(() => expect(hook.addProduct).toHaveBeenCalledWith(expect.objectContaining({
      name: 'كشري', sellingPrice: 45, size: '', kind: 'menu', stockQuantity: 0, purchasePrice: 0,
    })));
    expect(hook.addVariant).not.toHaveBeenCalled();
  });

  it('adds a dish with several sizes: the first with the product, the rest as options of it', async () => {
    render(<MenuPage />);
    fireEvent.click(await screen.findByRole('button', { name: /إضافة طبق/ }));
    fill(/^اسم الطبق/, 'لاتيه');
    fireEvent.click(screen.getByRole('button', { name: /إضافة حجم/ }));
    fill('اسم الحجم 1', 'صغير');
    fill('سعر صغير', '30');
    fill('اسم الحجم 2', 'كبير');
    fill('سعر كبير', '45');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الطبق' }));
    await waitFor(() => expect(hook.addVariant).toHaveBeenCalledWith(99, expect.objectContaining({ size: 'كبير', sellingPrice: 45 })));
    expect(hook.addProduct).toHaveBeenCalledWith(expect.objectContaining({ name: 'لاتيه', size: 'صغير', sellingPrice: 30, kind: 'menu' }));
  });

  it('refuses sizes without a name or with the same name', async () => {
    render(<MenuPage />);
    fireEvent.click(await screen.findByRole('button', { name: /إضافة طبق/ }));
    fill(/^اسم الطبق/, 'لاتيه');
    fireEvent.click(screen.getByRole('button', { name: /إضافة حجم/ }));
    fill('سعر الحجم 1', '30');
    fill('سعر الحجم 2', '45');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الطبق' }));
    expect(await screen.findByText(/اكتب اسم لكل حجم/)).toBeInTheDocument();
    fill('اسم الحجم 1', 'وسط');
    fill('اسم الحجم 2', 'وسط');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الطبق' }));
    expect(await screen.findByText(/نفس الاسم/)).toBeInTheDocument();
    expect(hook.addProduct).not.toHaveBeenCalled();
  });

  it('edits a size price with a reason, and adds a new size to an existing dish', async () => {
    render(<MenuPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل قهوة' }));
    fill('سعر كبير', '50');
    fireEvent.click(screen.getByRole('button', { name: /إضافة حجم/ }));
    fill('اسم الحجم 3', 'عائلي');
    fill('سعر عائلي', '80');
    fill(/سبب تغيير السعر/, 'زيادة البن');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الطبق' }));
    await waitFor(() => expect(hook.editVariant).toHaveBeenCalledWith(16, expect.objectContaining({ size: 'كبير', sellingPrice: 50, reason: 'زيادة البن', barcode: 'B16' })));
    expect(hook.addVariant).toHaveBeenCalledWith(5, expect.objectContaining({ size: 'عائلي', sellingPrice: 80 }));
    expect(hook.editVariant).toHaveBeenCalledTimes(1); // the small size did not change
  });

  it('removes a size', async () => {
    render(<MenuPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل قهوة' }));
    fireEvent.click(screen.getByRole('button', { name: 'حذف الحجم كبير' }));
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الطبق' }));
    await waitFor(() => expect(hook.removeVariant).toHaveBeenCalledWith(16));
  });

  it('shows no cost or margin when the cost report is not allowed', async () => {
    tablesApi.getFoodCostReport.mockRejectedValue(new Error('ممنوع'));
    render(<MenuPage />);
    const rows = await screen.findAllByTestId('dish-row');
    expect(within(rows[0]).getByText('يتحسب بعد الوصفة')).toBeInTheDocument();
  });
});
