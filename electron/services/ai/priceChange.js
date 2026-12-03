// How much a supplier's price moved between their last two invoices for the same item.
// `prices` are purchase prices, newest first. Fewer than two usable prices means we do not know.
function priceChangeOf(prices) {
  const [last, previous] = prices.map(Number);
  if (!(last > 0) || !(previous > 0)) return null;
  return {
    previousPrice: previous,
    lastPrice: last,
    changePct: Math.round(((last - previous) / previous) * 1000) / 10,
  };
}

module.exports = { priceChangeOf };
