import React from 'react';
import { render, screen } from '@testing-library/react';
import ForecastPanel from '../../src/components/recommendations/ForecastPanel.jsx';
import BranchPanel from '../../src/components/recommendations/BranchPanel.jsx';
import DigestPanel from '../../src/components/recommendations/DigestPanel.jsx';
import MenuEngineering from '../../src/components/recommendations/MenuEngineering.jsx';

const day = (extra = {}) => ({ date: '2026-12-03', weekday: 'الخميس', expectedOrders: 100, expectedRevenue: 1000, lastWeekRevenue: 1000, level: 'normal', ...extra });
const week = (days, extra = {}) => ({ ready: true, weekTotal: 1000, typicalCrew: null, confidence: 0.95, peak: null, days, ...extra });

describe('ForecastPanel', () => {
  test('a balanced week says so instead of inventing a busy day', () => {
    render(<ForecastPanel week={week([day(), day({ date: '2026-12-04', weekday: 'الجمعة' })])} />);
    expect(screen.getByText(/الأسبوع متوازن/)).toBeInTheDocument();
    expect(document.querySelectorAll('.rec-chart-bar.is-busy')).toHaveLength(0);
  });

  test('low confidence is admitted in the sentence under the chart', () => {
    render(<ForecastPanel week={week([day()], { confidence: 0.4 })} />);
    expect(screen.getByText(/البيانات لسه قليلة/)).toBeInTheDocument();
  });

  test('a crew note needs both busy and calm days with a suggestion, otherwise it is left out', () => {
    const busy = day({ weekday: 'الجمعة', level: 'busy', suggestedStaff: 5 });
    const { rerender } = render(<ForecastPanel week={week([busy], { peak: { days: ['الجمعة'], liftPct: 40 } })} />);
    expect(screen.queryByText(/عمالة/)).not.toBeInTheDocument(); // no calm day to compare with
    rerender(<ForecastPanel week={week([busy, day({ suggestedStaff: 3 })], { peak: { days: ['الجمعة'], liftPct: 40 } })} />);
    expect(screen.getByText(/٥ عمالة في الأيام دي مقابل ٣ في الأيام الهادية/)).toBeInTheDocument();
  });

  test('a day with no expected orders still gets a bar of minimum height instead of breaking', () => {
    render(<ForecastPanel week={week([day({ expectedOrders: 0 })])} />);
    expect(document.querySelector('.rec-chart-bar').style.height).toBe('10%');
  });
});

describe('BranchPanel', () => {
  const branch = (id, name, wastePct, extra = {}) => ({ id, name, revenue: 1000, invoices: 10, avgTicket: 100, share: 50, wasteCost: 10, wastePct, previousRevenue: 0, changePct: null, ...extra });
  const view = (branches) => ({ ready: true, periodDays: 30, total: 2000, branches });

  test('with no logged waste anywhere it says nothing is recorded yet and shows no bar', () => {
    render(<BranchPanel view={view([branch(1, 'أ', 0), branch(2, 'ب', 0)])} />);
    expect(screen.getByText(/لسه مفيش هالك متسجّل/)).toBeInTheDocument();
    for (const bar of document.querySelectorAll('.rec-bar > span')) expect(bar.style.width).toBe('0%');
  });

  test('a branch without sales shows a dash and is never flagged', () => {
    render(<BranchPanel view={view([branch(1, 'أ', 2), branch(2, 'ب', null, { revenue: 0 })])} />);
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(document.querySelector('.is-high')).toBeNull();
  });

  test('waste at one branch while the others have none is flagged', () => {
    render(<BranchPanel view={view([branch(1, 'أ', 4), branch(2, 'ب', 0)])} />);
    expect(screen.getByText('٤٪')).toHaveClass('is-high');
  });

  test('a lone measurable branch cannot be compared, so it is not flagged', () => {
    render(<BranchPanel view={view([branch(1, 'أ', 4), branch(2, 'ب', null)])} />);
    expect(document.querySelector('.is-high')).toBeNull();
  });
});

describe('DigestPanel', () => {
  test('before the first notification it says none was sent, and a disabled panel locks the hour', () => {
    render(<DigestPanel settings={{ enabled: false, hour: 9, lastSentOn: null }} busy={false} onChange={() => {}} />);
    expect(screen.getByText(/لسه ما اتبعتش إشعار/)).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  test('while saving, both controls are locked', () => {
    render(<DigestPanel settings={{ enabled: true, hour: 8, lastSentOn: null }} busy onChange={() => {}} />);
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('combobox')).toBeDisabled();
  });
});

describe('MenuEngineering', () => {
  test('the not-ready message reports what it has so far', () => {
    render(<MenuEngineering menu={{ ready: false, costedItems: 2, units: 9 }} />);
    expect(screen.getByText(/عندك دلوقتي ٢ صنف و٩ وحدة/)).toBeInTheDocument();
  });

  test('the edit-price button is hidden when nobody can navigate or there are no plowhorses', () => {
    const quadrants = { star: [], plowhorse: [], puzzle: [], dog: [] };
    render(<MenuEngineering menu={{ ready: true, quadrants, avgMargin: 10, popularThreshold: 5 }} onNavigate={() => {}} />);
    expect(screen.queryByRole('button', { name: 'عدّل السعر' })).not.toBeInTheDocument();
    expect(screen.getAllByText('مفيش أصناف هنا.')).toHaveLength(4);
  });

  test('a suggested price that is not higher than today\'s is not shown', () => {
    const horse = { variantId: 1, name: 'برجر', price: 50, margin: 10, marginPct: 20, units: 30, suggestedPrice: 50 };
    render(<MenuEngineering menu={{ ready: true, quadrants: { star: [], plowhorse: [horse], puzzle: [], dog: [] }, avgMargin: 10, popularThreshold: 5 }} />);
    expect(screen.queryByText(/السعر المقترح/)).not.toBeInTheDocument();
  });
});
