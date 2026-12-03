import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import RecommendationsPage from '../../src/pages/RecommendationsPage.jsx';
import * as aiApi from '../../src/api/ai.js';
import { money } from '../../src/components/recommendations/format.js';

vi.mock('../../src/api/ai.js', () => ({
  getPurchaseSuggestions: vi.fn(),
  getDeadStockReport: vi.fn(),
  getSalesAnomalies: vi.fn(),
  getSmartInsights: vi.fn(),
  getMonthlySavings: vi.fn(),
  getMenuEngineering: vi.fn(),
  getOwnerDigest: vi.fn(),
  dismissInsight: vi.fn(),
  snoozeInsight: vi.fn(),
  createPurchaseDrafts: vi.fn(),
}));

const beef = {
  id: 'stockout:1', kind: 'stockout', severity: 'critical', title: 'اللحمة هتخلص بعد يومين', why: 'بتتباع ٨ كجم في اليوم',
  impactEGP: 12400, confidence: 0.91,
  action: { page: 'suppliers', label: 'اعمل أمر شراء', kind: 'createPurchase', payload: { items: [{ variantId: 1, quantity: 60 }] } },
};
const cash = {
  id: 'cashflow-deficit', kind: 'cash_flow', severity: 'warning', title: 'عجز نقدي قريب', why: 'المصروفات أكتر من الداخل',
  impactEGP: 800, confidence: 0.5, action: { page: 'suppliers', label: 'افتح الموردين' },
};
const smart = (insights) => ({ supported: true, insights, summary: { count: insights.length, totalImpactEGP: insights.reduce((s, i) => s + i.impactEGP, 0) } });

const reorder = {
  totalItemsToReorder: 2, totalEstimatedBudget: 300,
  suggestions: [
    { variantId: 1, productName: 'لحمة', supplierId: 5, supplierName: 'الأمين للحوم', currentStock: 2, avgDailySales: 3, suggestedQuantity: 60, estimatedCost: 200, urgency: 'critical', daysRemaining: 1 },
    { variantId: 2, productName: 'عيش', supplierId: 6, supplierName: 'مخبز النور', currentStock: 5, avgDailySales: 10, suggestedQuantity: 40, estimatedCost: 100, urgency: 'warning', daysRemaining: 2 },
  ],
};
const draftResult = {
  totalAmount: 6000,
  drafts: [{ purchaseId: 9, invoiceNumber: 'PO-AI-12345601', totalAmount: 6000, supplierId: 5, supplierName: 'الأمين للحوم', supplierPhone: '01000000001', whatsappText: 'طلب شراء' }],
};

const menuItem = (variantId, name, extra = {}) => ({ variantId, name, price: 50, margin: 10, marginPct: 20, units: 30, ...extra });
const menuView = {
  ready: true, popularThreshold: 14.2, avgMargin: 27,
  quadrants: {
    star: [menuItem(1, 'شاورما')],
    plowhorse: [menuItem(2, 'برجر كريسبي', { suggestedPrice: 54 })],
    puzzle: [menuItem(3, 'سلطة جمبري')],
    dog: [],
  },
};

function setup({ insights = [beef, cash], sectorKey = 'cafe_restaurant', reorderData = reorder, savings = { month: '2026-12', total: 450, parts: [{ key: 'waste', value: 300 }, { key: 'stockout', value: 150 }], previousTotal: 300, changePct: 50, estimate: true } } = {}) {
  aiApi.getPurchaseSuggestions.mockResolvedValue(reorderData);
  aiApi.getDeadStockReport.mockResolvedValue({ totalDeadVariants: 0, totalTiedCapital: 0, estimatedHoldingCostPerYear: 0, items: [] });
  aiApi.getSalesAnomalies.mockResolvedValue({ anomaliesCount: 0, anomalies: [] });
  aiApi.getSmartInsights.mockResolvedValue(smart(insights));
  if (savings instanceof Error) aiApi.getMonthlySavings.mockRejectedValue(savings);
  else aiApi.getMonthlySavings.mockResolvedValue(savings);
  const onNavigate = vi.fn();
  render(<RecommendationsPage sectorKey={sectorKey} onNavigate={onNavigate} />);
  return { onNavigate };
}

describe('RecommendationsPage', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); window.open = vi.fn(); });

  test('shows the saving, what is at stake, and every card with its action', async () => {
    setup();
    expect(await screen.findByText('اللحمة هتخلص بعد يومين')).toBeInTheDocument();
    expect(screen.getByText(money(450))).toBeInTheDocument(); // saved this month
    expect(screen.getByText(money(13200))).toBeInTheDocument(); // at stake
    expect(screen.getByText('بيانات قليلة، راجعها بنفسك')).toBeInTheDocument(); // confidence 50%: honest about it
    expect(screen.getByRole('button', { name: 'اعمل أمر شراء' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'افتح الموردين' })).toBeInTheDocument();
  });

  test('before any saving exists it says so instead of showing a made-up figure', async () => {
    setup({ savings: { month: '2026-12', total: 0, parts: [], previousTotal: 0, changePct: null, estimate: true } });
    expect(await screen.findByText(/لسه مفيش وفر متسجّل الشهر ده/)).toBeInTheDocument();
  });

  test('if the saving figure fails to load, the rest of the screen still works', async () => {
    setup({ savings: new Error('boom') });
    expect(await screen.findByText('اللحمة هتخلص بعد يومين')).toBeInTheDocument();
    expect(screen.getByText(/لسه مفيش وفر متسجّل الشهر ده/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('the only red badge is the urgent card; others stay peach', async () => {
    setup();
    await screen.findByText('اللحمة هتخلص بعد يومين');
    expect(screen.getByText('عاجل', { selector: 'span.rec-pill' })).toHaveClass('rec-pill--critical');
    expect(screen.getByText('مهم', { selector: 'span.rec-pill' })).not.toHaveClass('rec-pill--critical');
    expect(screen.getByRole('button', { name: 'اعمل أمر شراء' })).toHaveClass('rec-btn--danger');
    expect(screen.getByRole('button', { name: 'افتح الموردين' })).toHaveClass('rec-btn--primary');
  });

  test('dismiss and snooze hide the card and tell the server which one', async () => {
    aiApi.dismissInsight.mockResolvedValue({ ok: true });
    aiApi.snoozeInsight.mockResolvedValue({ ok: true });
    setup();
    const card = (await screen.findByText('عجز نقدي قريب')).closest('li');
    fireEvent.click(within(card).getByRole('button', { name: 'تجاهل' }));
    await waitFor(() => expect(screen.queryByText('عجز نقدي قريب')).not.toBeInTheDocument());
    expect(aiApi.dismissInsight).toHaveBeenCalledWith({ insightId: 'cashflow-deficit', kind: 'cash_flow' });

    const beefCard = screen.getByText('اللحمة هتخلص بعد يومين').closest('li');
    fireEvent.click(within(beefCard).getByRole('button', { name: 'أجّل ٧ أيام' }));
    await waitFor(() => expect(screen.queryByText('اللحمة هتخلص بعد يومين')).not.toBeInTheDocument());
    expect(aiApi.snoozeInsight).toHaveBeenCalledWith({ insightId: 'stockout:1', kind: 'stockout' });
    expect(screen.getByText('مفيش حاجة محتاجة تدخّل دلوقتي.')).toBeInTheDocument();
  });

  test('a card without its own action just opens the page', async () => {
    const { onNavigate } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'افتح الموردين' }));
    expect(onNavigate).toHaveBeenCalledWith('suppliers');
    expect(aiApi.createPurchaseDrafts).not.toHaveBeenCalled();
  });

  test('ordering asks for a second tap, then makes the order and offers WhatsApp to the supplier', async () => {
    aiApi.createPurchaseDrafts.mockResolvedValue(draftResult);
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'اعمل أمر شراء' }));
    expect(aiApi.createPurchaseDrafts).not.toHaveBeenCalled(); // first tap only asks

    fireEvent.click(screen.getByRole('button', { name: 'تأكيد إنشاء أمر الشراء' }));
    await screen.findByRole('status');
    expect(aiApi.createPurchaseDrafts).toHaveBeenCalledWith({
      items: [{ variantId: 1, quantity: 60 }], insightId: 'stockout:1', impactEGP: 12400, confidence: 0.91,
    });
    expect(screen.getByText(/الأمين للحوم/)).toBeInTheDocument();
    expect(aiApi.getSmartInsights).toHaveBeenCalledTimes(2); // the list reloads so the ordered card rests

    fireEvent.click(screen.getByRole('button', { name: 'ابعت للمورد على واتساب' }));
    expect(window.open.mock.calls[0][0]).toContain('wa.me/201000000001');
  });

  test('cancelling the confirmation orders nothing', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'اعمل أمر شراء' }));
    fireEvent.click(screen.getByRole('button', { name: 'إلغاء' }));
    expect(screen.getByRole('button', { name: 'اعمل أمر شراء' })).toBeInTheDocument();
    expect(aiApi.createPurchaseDrafts).not.toHaveBeenCalled();
  });

  test('a failed order shows the reason and leaves the card in place', async () => {
    aiApi.createPurchaseDrafts.mockRejectedValue(new Error('لا يوجد موردين مسجلين في النظام. يرجى إضافة مورد أولاً.'));
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'اعمل أمر شراء' }));
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد إنشاء أمر الشراء' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('لا يوجد موردين');
    expect(screen.getByText('اللحمة هتخلص بعد يومين')).toBeInTheDocument();
  });

  test('the buy tab orders only the ticked rows, after a confirm tap', async () => {
    aiApi.createPurchaseDrafts.mockResolvedValue(draftResult);
    setup();
    await screen.findByText('اللحمة هتخلص بعد يومين');
    fireEvent.click(screen.getByRole('tab', { name: /ماذا أشتري/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'عيش' })); // untick the bread

    fireEvent.click(screen.getByRole('button', { name: 'اعمل أوامر الشراء' }));
    expect(aiApi.createPurchaseDrafts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد إنشاء أوامر الشراء' }));
    await waitFor(() => expect(aiApi.createPurchaseDrafts).toHaveBeenCalledWith({ items: [{ variantId: 1, quantity: 60 }] }));
  });

  test('with nothing ticked the order button is disabled', async () => {
    setup();
    await screen.findByText('اللحمة هتخلص بعد يومين');
    fireEvent.click(screen.getByRole('tab', { name: /ماذا أشتري/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'لحمة' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'عيش' }));
    expect(screen.getByRole('button', { name: 'اعمل أوامر الشراء' })).toBeDisabled();
  });

  test('a restaurant gets five tabs, anyone else four, and the tab list is labelled', async () => {
    setup();
    await screen.findByText('اللحمة هتخلص بعد يومين');
    expect(screen.getByRole('tablist', { name: 'أقسام التوصيات' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(5);
    expect(screen.getByRole('tab', { name: /الأولويات الذكية/ })).toHaveAttribute('aria-selected', 'true');
  });

  test('outside a restaurant there is no menu tab and its costs are never requested', async () => {
    setup({ sectorKey: 'retail' });
    await screen.findByText('اللحمة هتخلص بعد يومين');
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.queryByRole('tab', { name: /هندسة المنيو/ })).not.toBeInTheDocument();
    expect(aiApi.getMenuEngineering).not.toHaveBeenCalled();
  });

  test('the menu tab loads only when opened and shows each group with a suggested price for the plowhorse', async () => {
    aiApi.getMenuEngineering.mockResolvedValue(menuView);
    const { onNavigate } = setup();
    await screen.findByText('اللحمة هتخلص بعد يومين');
    expect(aiApi.getMenuEngineering).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: /هندسة المنيو/ }));
    const horses = await screen.findByRole('region', { name: 'أحصنة' });
    expect(within(horses).getByText('برجر كريسبي')).toBeInTheDocument();
    expect(within(horses).getByText(/السعر المقترح/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'نجوم' })).getByText('شاورما')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'كلاب' })).getByText('مفيش أصناف هنا.')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'نجوم' })).queryByText(/السعر المقترح/)).not.toBeInTheDocument();

    fireEvent.click(within(horses).getByRole('button', { name: 'عدّل السعر' }));
    expect(onNavigate).toHaveBeenCalledWith('products');

    fireEvent.click(screen.getByRole('tab', { name: /الأولويات الذكية/ }));
    fireEvent.click(screen.getByRole('tab', { name: /هندسة المنيو/ }));
    expect(aiApi.getMenuEngineering).toHaveBeenCalledTimes(1); // not re-fetched on every visit
  });

  test('without enough costed dishes the menu tab says how far off it is', async () => {
    aiApi.getMenuEngineering.mockResolvedValue({ ready: false, costedItems: 3, units: 12 });
    setup();
    await screen.findByText('اللحمة هتخلص بعد يومين');
    fireEvent.click(screen.getByRole('tab', { name: /هندسة المنيو/ }));
    expect(await screen.findByText(/محتاج على الأقل/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'نجوم' })).not.toBeInTheDocument();
  });

  test('if the menu is refused (costs are admin-only) the reason shows and the other tabs still work', async () => {
    aiApi.getMenuEngineering.mockRejectedValue(new Error('غير مصرح'));
    setup();
    await screen.findByText('اللحمة هتخلص بعد يومين');
    fireEvent.click(screen.getByRole('tab', { name: /هندسة المنيو/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('غير مصرح');
    fireEvent.click(screen.getByRole('tab', { name: /ماذا أشتري/ }));
    expect(await screen.findByRole('checkbox', { name: 'لحمة' })).toBeInTheDocument();
  });

  test('the buy tab flags a supplier price rise and a drop, and stays quiet about tiny moves', async () => {
    const withChange = (s, pc) => ({ ...s, priceChange: pc });
    setup({
      reorderData: {
        ...reorder,
        suggestions: [
          withChange(reorder.suggestions[0], { previousPrice: 100, lastPrice: 112, changePct: 12 }),
          withChange(reorder.suggestions[1], { previousPrice: 100, lastPrice: 100.4, changePct: 0.4 }),
          { variantId: 3, productName: 'جبنة', supplierId: 6, supplierName: 'مخبز النور', currentStock: 1, avgDailySales: 2, suggestedQuantity: 10, estimatedCost: 90, urgency: 'warning', priceChange: { previousPrice: 100, lastPrice: 90, changePct: -10 } },
        ],
      },
    });
    await screen.findByText('اللحمة هتخلص بعد يومين');
    fireEvent.click(screen.getByRole('tab', { name: /ماذا أشتري/ }));
    const rise = await screen.findByText(/↑.*عن آخر شراء/);
    expect(rise).toHaveClass('rec-chip--rise');
    const drop = screen.getByText(/↓.*عن آخر شراء/);
    expect(drop).not.toHaveClass('rec-chip--rise');
    expect(screen.getAllByText(/عن آخر شراء/)).toHaveLength(2); // the 0.4% move gets no chip
  });
});
