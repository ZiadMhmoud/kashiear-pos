// The smart-recommendations IPC channels: each one reaches the right service with the right arguments,
// and the lists the owner sees are built without what they already hid.
const mockHandlers = new Map();
const mockRun = jest.fn(() => ({ insights: [] }));
const mockBuild = jest.fn(() => ({ text: 'x' }));
let mockOwnerDigestOptions;

jest.mock('../../electron/handlers/safeHandle', () => ({ safeHandle: jest.fn((channel, handler) => mockHandlers.set(channel, handler)) }));
jest.mock('../../electron/database/db', () => ({ db: {}, dbPath: ':memory:' }));
jest.mock('../../electron/services/intelligence/insights/InsightEngine', () => ({ InsightEngine: jest.fn(() => ({ run: mockRun })) }));
jest.mock('../../electron/services/intelligence/insights/OwnerDigest', () => ({
  OwnerDigest: jest.fn((options) => { mockOwnerDigestOptions = options; return { build: mockBuild }; }),
}));
jest.mock('../../electron/services/recommendations.service', () => ({
  hiddenInsightIds: jest.fn(() => ['hidden-1']),
  dismissInsight: jest.fn(() => ({ ok: true })),
  snoozeInsight: jest.fn(() => ({ ok: true })),
  getMonthlySavings: jest.fn(() => ({ total: 5 })),
}));
jest.mock('../../electron/services/menuEngineering.service', () => ({ getMenuEngineering: jest.fn(() => ({ ready: false })) }));
jest.mock('../../electron/services/weeklyForecast.service', () => ({ getWeeklyForecast: jest.fn(() => ({ ready: false })) }));
jest.mock('../../electron/services/morningDigest.service', () => ({ getDigestSettings: jest.fn(() => ({ enabled: true })), setDigestSettings: jest.fn((p) => p) }));
jest.mock('../../electron/services/branchComparison.service', () => ({ getBranchComparison: jest.fn(() => ({ ready: false })) }));

const recommendations = require('../../electron/services/recommendations.service');
const menu = require('../../electron/services/menuEngineering.service');
const forecast = require('../../electron/services/weeklyForecast.service');
const branches = require('../../electron/services/branchComparison.service');
const digest = require('../../electron/services/morningDigest.service');
const { registerAdaptiveAssistantHandlers } = require('../../electron/handlers/adaptiveAssistant.handler');

const call = (channel, payload) => mockHandlers.get(channel)({ sender: { id: 1 } }, payload);

beforeAll(() => registerAdaptiveAssistantHandlers());
beforeEach(() => jest.clearAllMocks());

describe('recommendation channels', () => {
  test('every channel the screen uses is registered', () => {
    for (const channel of [
      'insights:getSmartInsights', 'insights:dismissInsight', 'insights:snoozeInsight', 'insights:getMonthlySavings',
      'insights:getMenuEngineering', 'insights:getWeeklyForecast', 'insights:getBranchComparison', 'insights:getOwnerDigest', 'insights:getDigestSettings', 'insights:setDigestSettings',
    ]) expect(mockHandlers.has(channel)).toBe(true);
  });

  test('the smart list leaves out what the owner hid, and its size is kept between 1 and 100', () => {
    call('insights:getSmartInsights', { sectorKey: 'retail', limit: 5000 });
    expect(mockRun).toHaveBeenLastCalledWith('retail', { limit: 100, exclude: ['hidden-1'] });
    call('insights:getSmartInsights', { sectorKey: 'retail', limit: -4 });
    expect(mockRun).toHaveBeenLastCalledWith('retail', { limit: 1, exclude: ['hidden-1'] });
    call('insights:getSmartInsights', { sectorKey: 'retail' });
    expect(mockRun).toHaveBeenLastCalledWith('retail', { limit: 30, exclude: ['hidden-1'] });
  });

  test('the morning digest is built without the cards the owner hid either', () => {
    expect(mockOwnerDigestOptions.exclude()).toEqual(['hidden-1']);
    call('insights:getOwnerDigest', { sectorKey: 'cafe_restaurant' });
    expect(mockBuild).toHaveBeenCalledWith('cafe_restaurant');
  });

  test('dismiss, snooze, saving, menu and branches pass straight to their services', () => {
    call('insights:dismissInsight', { insightId: 'a', kind: 'k' });
    expect(recommendations.dismissInsight).toHaveBeenCalledWith({ insightId: 'a', kind: 'k' });
    call('insights:snoozeInsight', { insightId: 'a', days: 3 });
    expect(recommendations.snoozeInsight).toHaveBeenCalledWith({ insightId: 'a', days: 3 });
    expect(call('insights:getMonthlySavings')).toEqual({ total: 5 });
    call('insights:getMenuEngineering');
    expect(menu.getMenuEngineering).toHaveBeenCalledTimes(1);
    call('insights:getBranchComparison');
    expect(branches.getBranchComparison).toHaveBeenCalledTimes(1);
  });

  test('digest settings are read and saved through the service, with the screen\'s values passed as they are', () => {
    expect(call('insights:getDigestSettings')).toEqual({ enabled: true });
    call('insights:setDigestSettings', { enabled: false, hour: 9 });
    expect(digest.setDigestSettings).toHaveBeenCalledWith({ enabled: false, hour: 9 });
  });

  test('only a restaurant asks the forecast for a crew hint', () => {
    call('insights:getWeeklyForecast', { sectorKey: 'cafe_restaurant' });
    expect(forecast.getWeeklyForecast).toHaveBeenLastCalledWith({ withCrew: true });
    call('insights:getWeeklyForecast', { sectorKey: 'retail' });
    expect(forecast.getWeeklyForecast).toHaveBeenLastCalledWith({ withCrew: false });
    call('insights:getWeeklyForecast');
    expect(forecast.getWeeklyForecast).toHaveBeenLastCalledWith({ withCrew: false });
  });
});
