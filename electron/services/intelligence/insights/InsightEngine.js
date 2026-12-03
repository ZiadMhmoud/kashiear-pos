let defaultDb = null;
try {
  defaultDb = require('../../../database/connection').db;
} catch {
  defaultDb = null;
}
const { InsightContext } = require('./InsightContext');
const { priorityOf } = require('./insightContract');
const { RetailPack } = require('./packs/retail');
const { GroceryPack } = require('./packs/grocery');
const { RestaurantPack } = require('./packs/restaurant');
const { AutoWorkshopPack } = require('./packs/autoWorkshop');
const { GymPack } = require('./packs/gym');
const { SalonPack } = require('./packs/salon');
const { CrmPack } = require('./packs/crm');
const { CommonPack } = require('./packs/common');

// A sector joins by adding its SectorPack here; the engine never mentions a sector by name.
const defaultPacks = () => [new RetailPack(), new GroceryPack(), new RestaurantPack(), new AutoWorkshopPack(),
  new GymPack(), new SalonPack(), new CrmPack()];
const PER_KIND_CAP = 10; // one noisy detector must not bury the others

class InsightEngine {
  #db;
  #now;
  #rules;
  #packs;
  #common;

  constructor({ db = defaultDb, packs = defaultPacks(), common = new CommonPack(), now = () => new Date(), rules = null } = {}) {
    this.#db = db;
    this.#now = now;
    this.#rules = rules;
    this.#packs = new Map(packs.map((p) => [p.sector, p]));
    this.#common = common;
  }

  // exclude: ids the owner dismissed or snoozed; they are dropped before the limit so the list stays full.
  run(sectorKey, { limit = 30, exclude = [] } = {}) {
    const pack = this.#packs.get(sectorKey);
    if (!this.#db) return { sector: sectorKey, supported: false, insights: [], summary: { count: 0, totalImpactEGP: 0, failedDetectors: 0 } };

    const now = this.#now();
    // Every sector gets the common checks (sales/discount anomalies, cash flow); a sector with its own pack gets those too.
    const ctx = new InsightContext({ db: this.#db, now, rules: this.#rules });
    const results = [this.#common.run(ctx), ...(pack ? [pack.run(ctx)] : [])];
    const found = results.flatMap((r) => r.insights);
    const failed = results.reduce((s, r) => s + r.failed, 0);

    const seen = new Set(exclude);
    const perKind = {};
    const insights = found
      .sort((a, b) => priorityOf(b) - priorityOf(a))
      .filter((i) => {
        if (seen.has(i.id)) return false;
        seen.add(i.id);
        perKind[i.kind] = (perKind[i.kind] || 0) + 1;
        return perKind[i.kind] <= PER_KIND_CAP;
      })
      .slice(0, limit);

    return {
      sector: sectorKey,
      supported: true,
      generatedAt: now.toISOString(),
      insights,
      summary: { count: insights.length, totalImpactEGP: insights.reduce((s, i) => s + i.impactEGP, 0), failedDetectors: failed },
    };
  }
}

module.exports = { InsightEngine };
