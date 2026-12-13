const { safeHandle } = require('./safeHandle');
const foodCostService = require('../services/foodCost.service');

// Read-only: the report only reads recipes and the sales ledger.
function registerFoodCostHandlers() {
  safeHandle('reports:getFoodCost', (_event, range) => foodCostService.getFoodCostReport(range));
}

module.exports = { registerFoodCostHandlers };
