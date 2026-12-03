// Who may do what on the smart-recommendations screen.
const { getPermissionForChannel } = require('../../electron/security/permissions');
const { makeInsight } = require('../../electron/services/intelligence/insights/insightContract');

const base = { id: 'a', sector: 's', kind: 'k', severity: 'info', title: 't', why: 'w', impactEGP: 1, confidence: 0.5 };

describe('recommendation channels', () => {
  test('reading insights, the saving, menu, forecast, branch and digest views, dismissing and snoozing need the reports view', () => {
    for (const channel of ['insights:getSmartInsights', 'insights:getMonthlySavings', 'insights:dismissInsight', 'insights:snoozeInsight',
      'insights:getMenuEngineering', 'insights:getWeeklyForecast', 'insights:getBranchComparison', 'insights:getOwnerDigest', 'insights:getDigestSettings']) {
      expect(getPermissionForChannel(channel)).toBe('reports.view');
    }
  });

  test('changing when the morning digest arrives is a standing setting, so it needs settings.manage', () => {
    expect(getPermissionForChannel('insights:setDigestSettings')).toBe('settings.manage');
  });

  test('placing orders from the screen needs the purchases permission, like the old single draft', () => {
    expect(getPermissionForChannel('ai:createPurchaseDrafts')).toBe('purchases.manage');
    expect(getPermissionForChannel('ai:createPurchaseDraft')).toBe('purchases.manage');
  });
});

describe('insight action contract', () => {
  test('a plain action only names a page', () => {
    expect(makeInsight({ ...base, action: { page: 'reports', label: 'افتح' } }).action).toEqual({ page: 'reports', label: 'افتح' });
  });

  test('an action with a kind keeps its payload, and an unknown kind is refused', () => {
    const payload = { items: [{ variantId: 1, quantity: 2 }] };
    expect(makeInsight({ ...base, action: { page: 'suppliers', label: 'اطلب', kind: 'createPurchase', payload } }).action)
      .toEqual({ page: 'suppliers', label: 'اطلب', kind: 'createPurchase', payload });
    expect(() => makeInsight({ ...base, action: { page: 'x', label: 'y', kind: 'deleteEverything' } })).toThrow('bad action kind');
  });
});
