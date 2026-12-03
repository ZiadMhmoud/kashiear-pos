// Menu engineering for the recommendations screen: every costed dish is a star, a plowhorse (sells a lot,
// earns little), a puzzle (earns a lot, sells little) or a dog. The classification itself is the restaurant
// pack's (so the cards and this view never disagree). Margins reveal costs, so this is admin-only like the
// food cost report.
const { db } = require('../database/db');
const { requireAdmin } = require('./auth.service');
const { InsightContext } = require('./intelligence/insights/InsightContext');
const { classifyMenu, plowhorsePrice } = require('./intelligence/insights/packs/restaurant');

const round1 = (n) => Math.round(n * 10) / 10;
const nameOf = (v) => [v.product_name, v.size, v.color].filter(Boolean).join(' - ');

function getMenuEngineering({ now = new Date() } = {}) {
  requireAdmin();
  const menu = classifyMenu(new InsightContext({ db, now, rules: null }));
  if (!menu.ready) return { ready: false, costedItems: menu.items, units: menu.units };

  const quadrants = { star: [], plowhorse: [], puzzle: [], dog: [] };
  for (const i of menu.items) {
    const item = {
      variantId: i.v.variant_id,
      name: nameOf(i.v),
      units: i.m.units,
      price: i.v.selling_price,
      margin: round1(i.margin),
      marginPct: round1((i.margin / i.v.selling_price) * 100),
    };
    if (i.cls === 'plowhorse') item.suggestedPrice = plowhorsePrice(i, menu.avgMargin);
    quadrants[i.cls].push(item);
  }
  for (const list of Object.values(quadrants)) list.sort((a, b) => b.units - a.units);

  return {
    ready: true,
    quadrants,
    avgMargin: round1(menu.avgMargin),
    popularThreshold: round1(menu.popular),
    confidence: Math.round(menu.confidence * 100) / 100,
  };
}

module.exports = { getMenuEngineering };
