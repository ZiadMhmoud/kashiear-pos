const { safeHandle } = require('./safeHandle');
const wasteService = require('../services/waste.service');

function registerWasteHandlers() {
  safeHandle('waste:getReasons', () => wasteService.getReasons());
  safeHandle('waste:record', (_event, data) => wasteService.recordWaste(data));
  safeHandle('waste:getReport', (_event, range) => wasteService.getWasteReport(range));
}

module.exports = { registerWasteHandlers };
