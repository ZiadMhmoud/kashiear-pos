// Next seven days of orders (and takings), from the same level + weekday-pattern model the stock forecasts use, with a
// rough crew hint for restaurants. Orders drive the chart and the busy/slow call; takings ride along. Revenue is the owner's business, so this is admin-only like the other owner views.
const { db } = require('../database/db');
const { requireAdmin } = require('./auth.service');
const { buildModel, forecastUnits, dayKey, addDays, daysBetween } = require('./intelligence/insights/demandModel');

const WINDOW_DAYS = 56;
const MIN_ACTIVE_DAYS = 14; // below this the weekday pattern is noise, so we say so instead of drawing a forecast
const MIN_ATTENDANCE_DAYS = 7;
const BUSY = 1.15;
const SLOW = 0.85;
const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

// Average people checked in per working day over the last four weeks, or null when too little was recorded.
function typicalCrew(now) {
  const rows = db.prepare(`
    SELECT attendance_date AS d, COUNT(DISTINCT user_id) AS n FROM attendance_records
    WHERE attendance_date >= ? GROUP BY attendance_date
  `).all(dayKey(addDays(now, -28)));
  if (rows.length < MIN_ATTENDANCE_DAYS) return null;
  return rows.reduce((s, r) => s + r.n, 0) / rows.length;
}

function getWeeklyForecast({ now = new Date(), withCrew = false } = {}) {
  requireAdmin();
  const yesterday = addDays(now, -1); // today is still being sold, so the model learns from finished days only
  const rows = db.prepare(`
    SELECT date(created_at, 'localtime') AS d, SUM(total_amount) AS revenue, COUNT(*) AS orders FROM sales
    WHERE date(created_at, 'localtime') >= ? AND date(created_at, 'localtime') <= ? GROUP BY d
  `).all(dayKey(addDays(yesterday, -(WINDOW_DAYS - 1))), dayKey(yesterday));

  const series = new Array(WINDOW_DAYS).fill(0);
  const orderSeries = new Array(WINDOW_DAYS).fill(0);
  for (const r of rows) {
    const idx = WINDOW_DAYS - 1 - daysBetween(new Date(`${r.d}T00:00:00`), yesterday);
    if (idx >= 0 && idx < WINDOW_DAYS) { series[idx] += Number(r.revenue || 0); orderSeries[idx] += Number(r.orders || 0); }
  }

  const model = buildModel(series, yesterday);
  if (model.activeDays < MIN_ACTIVE_DAYS) return { ready: false, activeDays: model.activeDays, needed: MIN_ACTIVE_DAYS };

  const orderModel = buildModel(orderSeries, yesterday);
  const expected = Array.from({ length: 7 }, (_, k) => forecastUnits(model, addDays(now, k), 1));
  const orders = Array.from({ length: 7 }, (_, k) => forecastUnits(orderModel, addDays(now, k), 1));
  const average = orders.reduce((a, b) => a + b, 0) / 7;
  const crew = withCrew ? typicalCrew(now) : null;

  const days = expected.map((value, k) => {
    const date = addDays(now, k);
    const ratio = average > 0 ? orders[k] / average : 1;
    const lastWeek = series[WINDOW_DAYS - 1 - daysBetween(addDays(date, -7), yesterday)];
    const day = {
      date: dayKey(date),
      weekday: DAYS_AR[date.getDay()],
      expectedOrders: Math.round(orders[k]),
      expectedRevenue: Math.round(value),
      lastWeekRevenue: Math.round(lastWeek || 0),
      level: ratio >= BUSY ? 'busy' : ratio <= SLOW ? 'slow' : 'normal',
    };
    // A hint, not a rota: the usual crew scaled by how busy the day looks, never below 60% or above 150% of it.
    if (crew) day.suggestedStaff = Math.max(1, Math.ceil(crew * Math.min(1.5, Math.max(0.6, ratio))));
    return day;
  });

  // How much busier the busy days are than the week's average, for the sentence under the chart.
  const busy = days.filter((d) => d.level === 'busy');
  const peak = busy.length && average > 0
    ? { days: busy.map((d) => d.weekday), liftPct: Math.round((busy.reduce((sum, d) => sum + d.expectedOrders, 0) / busy.length / average - 1) * 100) }
    : null;

  return {
    ready: true,
    days,
    peak,
    weekTotal: days.reduce((sum, d) => sum + d.expectedRevenue, 0), // the sum of what is shown, so the screen adds up
    typicalCrew: crew ? Math.round(crew * 10) / 10 : null,
    confidence: Math.round(model.confidence * 100) / 100,
  };
}

module.exports = { getWeeklyForecast };
