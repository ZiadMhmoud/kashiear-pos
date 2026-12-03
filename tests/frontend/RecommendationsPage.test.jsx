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
  getWeeklyForecast: vi.fn(),
  getBranchComparison: vi.fn(),
  getDigestSettings: vi.fn(),
  setDigestSettings: vi.fn(),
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

function setup({ insights = [beef, cash], sectorKey = 'cafe_restaurant', reorderData = reorder, forecast = null, branchView = null, digest = null, savings = { month: '2026-12', total: 450, parts: [{ key: 'waste', value: 300 }, { key: 'stockout', value: 150 }], previousTotal: 300, changePct: 50, estimate: true } } = {}) {
  // a side panel's data is optional: null means that call is refused, as it is for anyone but the owner
  const answer = (mock, value) => (value ? mock.mockResolvedValue(value) : mock.mockRejectedValue(new Error('غير مصرح')));
  answer(aiApi.getWeeklyForecast, forecast);
  answer(aiApi.getBranchComparison, branchView);
  answer(aiApi.getDigestSettings, digest);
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
    expect(aiApi.getWeeklyForecast).not.toHaveBeenCalled(); // the forecast is a restaurant panel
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
  const week = {
    ready: true, weekTotal: 21000, typicalCrew: 3, confidence: 0.9, peak: { days: ['الجمعة', 'السبت'], liftPct: 35 },
    days: [
      { date: '2026-12-03', weekday: 'الخميس', expectedOrders: 200, expectedRevenue: 2500, lastWeekRevenue: 2000, level: 'normal', suggestedStaff: 3 },
      { date: '2026-12-04', weekday: 'الجمعة', expectedOrders: 340, expectedRevenue: 5000, lastWeekRevenue: 5000, level: 'busy', suggestedStaff: 5 },
      { date: '2026-12-05', weekday: 'السبت', expectedOrders: 300, expectedRevenue: 4500, lastWeekRevenue: 4000, level: 'busy', suggestedStaff: 5 },
      { date: '2026-12-06', weekday: 'الأحد', expectedOrders: 120, expectedRevenue: 1500, lastWeekRevenue: 0, level: 'slow', suggestedStaff: 2 },
    ],
  };
  const branchView = {
    ready: true, periodDays: 30, total: 4000,
    branches: [
      { id: 1, name: 'مدينة نصر', revenue: 1000, invoices: 20, avgTicket: 50, share: 25, wasteCost: 68, wastePct: 6.8, previousRevenue: 1500, changePct: -33.3 },
      { id: 2, name: 'المعادي', revenue: 2000, invoices: 30, avgTicket: 67, share: 50, wasteCost: 62, wastePct: 3.1, previousRevenue: 0, changePct: null },
      { id: 3, name: 'الشيخ زايد', revenue: 1000, invoices: 10, avgTicket: 100, share: 25, wasteCost: 24, wastePct: 2.4, previousRevenue: 900, changePct: 11 },
      { id: null, name: 'غير محدد الفرع', revenue: 50, invoices: 1, avgTicket: 50, share: 1, wasteCost: 0, wastePct: 0, previousRevenue: 0, changePct: null },
    ],
  };
  const digestOn = { enabled: true, hour: 8, lastSentOn: '2026-12-02' };

  test('the side panels sit next to every tab, not inside one', async () => {
    setup({ forecast: week, branchView, digest: digestOn });
    expect(await screen.findByRole('region', { name: 'توقع الأسبوع الجاي' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'مقارنة الفروع' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'الملخص الصباحي' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /ماذا أشتري/ }));
    expect(await screen.findByRole('checkbox', { name: 'لحمة' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'توقع الأسبوع الجاي' })).toBeInTheDocument();
  });

  test('the forecast panel marks the busy days and explains the lift and the crew', async () => {
    setup({ forecast: week, digest: digestOn });
    const panel = await screen.findByRole('region', { name: 'توقع الأسبوع الجاي' });
    expect(aiApi.getWeeklyForecast).toHaveBeenCalledWith({ sectorKey: 'cafe_restaurant' });
    expect(panel.querySelectorAll('.rec-chart-bar.is-busy')).toHaveLength(2);
    expect(within(panel).getByText('جمعة')).toBeInTheDocument();
    expect(within(panel).getByText(/أعلى من متوسط الأسبوع بـ/)).toHaveTextContent('٣٥٪');
    expect(within(panel).getByText(/٥ عمالة في الأيام دي مقابل ٢ في الأيام الهادية/)).toBeInTheDocument();
  });

  test('without enough history the forecast panel says how many selling days it needs', async () => {
    setup({ forecast: { ready: false, activeDays: 5, needed: 14 } });
    expect(await screen.findByText(/محتاج على الأقل ١٤ يوم/)).toBeInTheDocument();
  });

  test('no forecast panel outside restaurants, and its data is never requested there', async () => {
    setup({ sectorKey: 'retail', forecast: week, digest: digestOn });
    await screen.findByRole('region', { name: 'الملخص الصباحي' });
    expect(screen.queryByRole('region', { name: 'توقع الأسبوع الجاي' })).not.toBeInTheDocument();
    expect(aiApi.getWeeklyForecast).not.toHaveBeenCalled();
  });

  test('the branch panel shows waste as a share of sales and flags only the clearly worst branch', async () => {
    setup({ branchView, digest: digestOn });
    const panel = await screen.findByRole('region', { name: 'مقارنة الفروع' });
    expect(within(panel).getByText('٦٫٨٪')).toHaveClass('is-high');
    expect(within(panel).getByText('٣٫١٪')).not.toHaveClass('is-high');
    expect(within(panel).queryByText('غير محدد الفرع')).not.toBeInTheDocument();
    expect(within(panel).getByText(/أعلى من متوسط باقي الفروع/)).toBeInTheDocument();
  });

  test('similar waste shares flag nobody, and no logged waste says so', async () => {
    const even = { ...branchView, branches: branchView.branches.map((b) => (b.id ? { ...b, wastePct: 3 } : b)) };
    setup({ branchView: even });
    const panel = await screen.findByRole('region', { name: 'مقارنة الفروع' });
    expect(panel.querySelector('.is-high')).toBeNull();
    expect(within(panel).getByText('نسب الهالك متقاربة بين الفروع.')).toBeInTheDocument();
  });

  test('a single branch (comparison not ready) leaves no branch panel', async () => {
    setup({ branchView: { ready: false, branches: 1 }, digest: digestOn });
    await screen.findByRole('region', { name: 'الملخص الصباحي' });
    expect(screen.queryByRole('region', { name: 'مقارنة الفروع' })).not.toBeInTheDocument();
  });

  test('the digest panel shows its state and saves a change of switch and hour', async () => {
    aiApi.setDigestSettings.mockImplementation(async (next) => ({ ...next, lastSentOn: '2026-12-02' }));
    setup({ digest: digestOn });
    const panel = await screen.findByRole('region', { name: 'الملخص الصباحي' });
    expect(within(panel).getByRole('checkbox')).toBeChecked();
    expect(within(panel).getByRole('combobox')).toHaveValue('8');
    expect(within(panel).getByText(/آخر إشعار: ٢ ديسمبر/)).toBeInTheDocument();

    fireEvent.change(within(panel).getByRole('combobox'), { target: { value: '10' } });
    await waitFor(() => expect(aiApi.setDigestSettings).toHaveBeenLastCalledWith({ enabled: true, hour: 10 }));
    await waitFor(() => expect(within(panel).getByRole('combobox')).toHaveValue('10'));

    fireEvent.click(within(panel).getByRole('checkbox'));
    await waitFor(() => expect(aiApi.setDigestSettings).toHaveBeenLastCalledWith({ enabled: false, hour: 10 }));
    await waitFor(() => expect(within(panel).getByRole('combobox')).toBeDisabled()); // no hour to pick while it is off
  });

  test('a refused save shows the reason and keeps the previous setting', async () => {
    aiApi.setDigestSettings.mockRejectedValue(new Error('غير مصرح'));
    setup({ digest: digestOn });
    const panel = await screen.findByRole('region', { name: 'الملخص الصباحي' });
    fireEvent.click(within(panel).getByRole('checkbox'));
    expect(await screen.findByRole('alert')).toHaveTextContent('غير مصرح');
    expect(within(panel).getByRole('checkbox')).toBeChecked();
  });

  test('for anyone refused the owner numbers, the panels simply do not appear and the rest works', async () => {
    setup();
    expect(await screen.findByText('اللحمة هتخلص بعد يومين')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'توقع الأسبوع الجاي' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'مقارنة الفروع' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'الملخص الصباحي' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
