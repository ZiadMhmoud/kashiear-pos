const { safeHandle } = require('./safeHandle');
const { adaptiveEngine } = require('../services/intelligence/AdaptiveEngine');
const { SupplierAnomalyGuard } = require('../services/intelligence/SupplierAnomalyGuard');
const { AdaptivePosAutoFill } = require('../services/intelligence/AdaptivePosAutoFill');
const { DynamicSafetyStockEngine } = require('../services/intelligence/DynamicSafetyStockEngine');
const { getSectorIntelligenceProfile } = require('../services/intelligence/domain/SectorIntelligenceProfiles');
const { SectorRuleEvaluator } = require('../services/intelligence/domain/SectorRuleEvaluator');
const FraudAndTheftSensor = require('../services/intelligence/FraudAndTheftSensor');
const MarketBasketEngine = require('../services/intelligence/MarketBasketEngine');
const CashFlowRunwayPredictor = require('../services/intelligence/CashFlowRunwayPredictor');
const GymIntelligenceEngine = require('../services/intelligence/GymIntelligenceEngine');
const LegalIntelligenceEngine = require('../services/intelligence/LegalIntelligenceEngine');
const { InsightEngine } = require('../services/intelligence/insights/InsightEngine');
const { OwnerDigest } = require('../services/intelligence/insights/OwnerDigest');
const { db } = require('../database/db');
const recommendationsService = require('../services/recommendations.service');
const menuEngineeringService = require('../services/menuEngineering.service');
const weeklyForecastService = require('../services/weeklyForecast.service');
const branchComparisonService = require('../services/branchComparison.service');
const morningDigestService = require('../services/morningDigest.service');

const supplierAnomalyGuard = new SupplierAnomalyGuard();
const adaptivePosAutoFill = new AdaptivePosAutoFill();
const dynamicSafetyStockEngine = new DynamicSafetyStockEngine();
const sectorRuleEvaluator = new SectorRuleEvaluator();
const fraudAndTheftSensor = new FraudAndTheftSensor();
const marketBasketEngine = new MarketBasketEngine();
const cashFlowRunwayPredictor = new CashFlowRunwayPredictor();
const gymIntelligenceEngine = new GymIntelligenceEngine();
const legalIntelligenceEngine = new LegalIntelligenceEngine();
const insightEngine = new InsightEngine();
const ownerDigest = new OwnerDigest({ db, engine: insightEngine, exclude: () => recommendationsService.hiddenInsightIds() });

function registerAdaptiveAssistantHandlers() {
  /**
   * Track user/admin interaction event
   */
  safeHandle('adaptive:trackEvent', (event, payload) => {
    adaptiveEngine.trackEvent(payload);
    return { ok: true };
  });

  /**
   * Get intelligent recommendations tailored to admin habits & current screen
   */
  safeHandle('adaptive:getRecommendations', (event, payload) => {
    const { userId, currentAction, limit } = payload || {};
    return adaptiveEngine.getSmartRecommendations({ userId, currentAction, limit });
  });

  /**
   * Check if an entered financial metric (invoice total, return, discount) is an outlier
   */
  safeHandle('adaptive:checkAnomaly', (event, payload) => {
    const { actionType, entityType, value, metricField } = payload || {};
    return adaptiveEngine.checkMetricAnomaly({ actionType, entityType, value, metricField });
  });

  /**
   * In-line verification for purchase invoices before saving
   */
  safeHandle('adaptive:verifySupplierInvoice', (event, payload) => {
    const { supplierId, totalAmount, items } = payload || {};
    return supplierAnomalyGuard.verifyPurchaseInvoice({ supplierId, totalAmount, items });
  });

  /**
   * Get statistical profile for a supplier
   */
  safeHandle('adaptive:getSupplierStats', (event, payload) => {
    const { supplierId } = payload || {};
    return supplierAnomalyGuard.getSupplierStats(supplierId);
  });

  /**
   * Get smart defaults for POS checkout (payment method, warehouse)
   */
  safeHandle('adaptive:getPosSmartDefaults', (event, payload) => {
    const { branchId, userId } = payload || {};
    const payment = adaptivePosAutoFill.getSmartPaymentDefault({ branchId });
    const warehouseId = adaptivePosAutoFill.getSmartWarehouseDefault({ branchId, userId });
    return { ...payment, warehouseId };
  });

  /**
   * Get dynamic inventory safety stock and reorder points
   */
  safeHandle('adaptive:getDynamicLowStock', (event, payload) => {
    const { warehouseId, onlyLowStock } = payload || {};
    return dynamicSafetyStockEngine.evaluateInventoryStock({ warehouseId, onlyLowStock: onlyLowStock !== false });
  });

  /**
   * Get sector tailored intelligence profile
   */
  safeHandle('adaptive:getSectorProfile', (event, payload) => {
    return getSectorIntelligenceProfile(payload?.sectorKey);
  });

  /**
   * Evaluate sector-specific rules (salon commission, law firm deadlines, grocery scales)
   */
  safeHandle('adaptive:evaluateSectorOperation', (event, payload) => {
    const { sectorKey, operationType, data } = payload || {};
    return sectorRuleEvaluator.evaluate(sectorKey, operationType, data);
  });

  /**
   * Re-train workflow patterns from recent history
   */
  safeHandle('adaptive:refreshModels', (event, payload) => {
    const { userId } = payload || {};
    return adaptiveEngine.refreshModels({ userId });
  });

  /**
   * Forensic audit using Benford's Law (detects synthetic or fabricated numbers)
   */
  safeHandle('adaptive:auditBenfordLedger', (event, payload) => {
    return fraudAndTheftSensor.evaluateBenfordDistribution(payload || {});
  });

  /**
   * Internal cashier theft & shift risk sensor (no-sale drawer opens, void spikes)
   */
  safeHandle('adaptive:evaluateShiftTheftRisk', (event, payload) => {
    return fraudAndTheftSensor.evaluateShiftTheftRisk(payload || {});
  });

  /**
   * Market basket cross-sell recommendations (Apriori association rules)
   */
  safeHandle('adaptive:getCrossSellRecommendations', (event, payload) => {
    const { cartVariantIds, limit } = payload || {};
    return marketBasketEngine.getRecommendations({ cartVariantIds, limit });
  });

  /**
   * Cash-flow runway & impending deficit predictor
   */
  safeHandle('adaptive:predictCashRunway', (event, payload) => {
    return cashFlowRunwayPredictor.predictRunway(payload || {});
  });


  /**
   * Unified smart insights for a sector (same shape in every sector)
   */
  safeHandle('insights:getSmartInsights', (event, payload) => {
    const { sectorKey, limit } = payload || {};
    return insightEngine.run(String(sectorKey || ''), {
      limit: Math.min(100, Math.max(1, Number(limit) || 30)),
      exclude: recommendationsService.hiddenInsightIds(),
    });
  });

  // What the owner does with a card, and the monthly saving figure.
  safeHandle('insights:dismissInsight', (event, payload) => recommendationsService.dismissInsight(payload));
  safeHandle('insights:snoozeInsight', (event, payload) => recommendationsService.snoozeInsight(payload));
  safeHandle('insights:getMonthlySavings', () => recommendationsService.getMonthlySavings());
  safeHandle('insights:getMenuEngineering', () => menuEngineeringService.getMenuEngineering());
  safeHandle('insights:getWeeklyForecast', (event, payload) => weeklyForecastService.getWeeklyForecast({ withCrew: payload?.sectorKey === 'cafe_restaurant' }));
  safeHandle('insights:getBranchComparison', () => branchComparisonService.getBranchComparison());
  safeHandle('insights:getDigestSettings', () => morningDigestService.getDigestSettings());
  safeHandle('insights:setDigestSettings', (event, payload) => morningDigestService.setDigestSettings(payload));

  /**
   * Morning summary text for the owner (the owner sends it from a wa.me link)
   */
  safeHandle('insights:getOwnerDigest', (event, payload) => ownerDigest.build(String(payload?.sectorKey || '')));

  /**
   * Gym Churn Predictor
   */
  safeHandle('gymIntelligence:evaluateMemberChurnRisk', (event, payload) => {
    return gymIntelligenceEngine.evaluateMemberChurnRisk(payload || {});
  });

  /**
   * Gym Peak-Hour Density Forecaster
   */
  safeHandle('gymIntelligence:evaluatePeakHours', (event, payload) => {
    return gymIntelligenceEngine.evaluatePeakHours(payload || {});
  });

  /**
   * Legal Statutory Appeal Deadlines
   */
  safeHandle('legalIntelligence:calculateStatutoryDeadlines', (event, payload) => {
    return legalIntelligenceEngine.calculateStatutoryDeadlines(payload || {});
  });

  /**
   * Legal Case Profitability Index
   */
  safeHandle('legalIntelligence:evaluateCaseProfitability', (event, payload) => {
    return legalIntelligenceEngine.evaluateCaseProfitability(payload || {});
  });

  /**
   * Legal Firm-wide Critical Deadlines
   */
  safeHandle('legalIntelligence:getFirmCriticalDeadlines', (event, payload) => {
    return legalIntelligenceEngine.getFirmCriticalDeadlines(payload || {});
  });
}

module.exports = { registerAdaptiveAssistantHandlers };
