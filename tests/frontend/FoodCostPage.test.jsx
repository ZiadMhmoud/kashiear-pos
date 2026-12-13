import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import FoodCostPage from '../../src/pages/FoodCostPage.jsx';
import * as tablesApi from '../../src/api/tables.js';

vi.mock('../../src/api/tables.js', () => ({ getFoodCostReport: vi.fn() }));

const report = {
  range: { startDate: '2026-11-04', endDate: '2026-12-03' },
  targetFoodCostPct: 35,
  summary: { dishes: 3, highFoodCost: 1, missingPrice: 1, revenue: 1200, cost: 420, profit: 780, foodCostPct: 35 },
  items: [
    { variantId: 1, name: 'برجر', price: 80, cost: 22, margin: 58, foodCostPct: 27.5, hasMissingPrice: false, unitsSold: 10, revenue: 800, profit: 580, status: 'ok' },
    { variantId: 2, name: 'ستيك', price: 200, cost: 120, margin: 80, foodCostPct: 60, hasMissingPrice: false, unitsSold: 2, revenue: 400, profit: 160, status: 'high' },
    { variantId: 3, name: 'ساندوتش', price: 20, cost: 15, margin: 5, foodCostPct: 75, hasMissingPrice: true, unitsSold: 0, revenue: 0, profit: 0, status: 'missing_price' },
  ],
  noRecipe: [{ variantId: 9, name: 'مياه', unitsSold: 4 }],
};

describe('FoodCostPage', () => {
  beforeEach(() => { vi.clearAllMocks(); tablesApi.getFoodCostReport.mockResolvedValue(report); });

  test('shows the summary, every dish with its status, and the items sold without a recipe', async () => {
    render(<FoodCostPage />);
    expect(await screen.findByText('برجر')).toBeInTheDocument();
    expect(screen.getByText('780')).toBeInTheDocument();
    expect(screen.getByText('35%', { selector: 'b' })).toBeInTheDocument();
    expect(screen.getByText('تكلفة عالية', { selector: 'span.fc-pill' })).toBeInTheDocument();
    expect(screen.getByText('سعر مكوّن ناقص', { selector: 'span.fc-pill' })).toBeInTheDocument();
    expect(screen.getByText(/1 وجبة فيها مكوّن من غير سعر شراء/)).toBeInTheDocument();
    expect(screen.getByText(/مياه/)).toBeInTheDocument();
  });

  test('a dish with a missing ingredient price shows dashes, not a made-up cost', async () => {
    render(<FoodCostPage />);
    const row = (await screen.findByText('ساندوتش')).closest('tr');
    expect(row.textContent).not.toContain('75%');
    expect(row.querySelectorAll('td')[1].textContent).toBe('—');
  });

  test('the filter keeps only the chosen status, and the period reloads the report', async () => {
    render(<FoodCostPage />);
    await screen.findByText('برجر');
    fireEvent.click(screen.getByRole('button', { name: /تكلفة عالية \(1\)/ }));
    expect(screen.queryByText('برجر')).not.toBeInTheDocument();
    expect(screen.getByText('ستيك')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'آخر 7 أيام' }));
    await waitFor(() => expect(tablesApi.getFoodCostReport).toHaveBeenCalledTimes(2));
    const [{ startDate, endDate }] = tablesApi.getFoodCostReport.mock.calls[1];
    expect((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000).toBe(6);
  });

  test('no recipes shows how to start, and an error is shown', async () => {
    tablesApi.getFoodCostReport.mockResolvedValueOnce({ ...report, items: [], noRecipe: [], summary: { ...report.summary, dishes: 0, highFoodCost: 0, missingPrice: 0 } });
    const { unmount } = render(<FoodCostPage />);
    expect(await screen.findByText(/مفيش وجبات ليها وصفة/)).toBeInTheDocument();
    unmount();
    tablesApi.getFoodCostReport.mockRejectedValueOnce(new Error('مفيش صلاحية'));
    render(<FoodCostPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('مفيش صلاحية');
  });
});
