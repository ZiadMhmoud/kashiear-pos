const { InsightEngine } = require('../../electron/services/intelligence/insights/InsightEngine');
const { OwnerDigest } = require('../../electron/services/intelligence/insights/OwnerDigest');
const { dayKey, addDays } = require('../../electron/services/intelligence/insights/demandModel');

// Wednesday noon in Cairo, as a fixed instant so the result does not depend on the machine's timezone.
const NOW = new Date('2026-11-25T10:00:00Z');
const sqlUtc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const ago = (hours) => sqlUtc(new Date(NOW.getTime() - hours * 3600000));
const dbOf = (routes) => ({ prepare: (sql) => ({ all: () => (routes.find(([t]) => sql.includes(t)) || [null, []])[1] }) });
const engineOf = (routes) => new InsightEngine({ db: dbOf(routes), now: () => NOW });
function run(sector, routes) {
  const r = engineOf(routes).run(sector);
  expect(r.summary.failedDetectors).toBe(0);
  return r;
}
const ids = (r) => r.insights.map((i) => i.id);

// 8 weeks of steady 1000/day, except yesterday (Tuesday) which collapsed.
const yesterday = dayKey(addDays(NOW, -1));
const daily = Array.from({ length: 56 }, (_, i) => dayKey(addDays(NOW, -i - 1)))
  .map((d) => (d === yesterday ? { d, revenue: 200, cash_in: 200, n: 4, credit: 50 } : { d, revenue: 1000, cash_in: 1000, n: 20, credit: 0 }));

describe('common checks (every sector)', () => {
  test('flags yesterday as far below the same weekday, in a sector with no pack of its own', () => {
    const r = run('law_firm', [['AS cash_in', daily]]);
    const a = r.insights.find((i) => i.kind === 'sales_anomaly');
    expect(a.data).toMatchObject({ revenue: 200, expected: 1000 });
    expect(a.severity).toBe('warning');
  });

  test('a normal day produces no anomaly', () => {
    const normal = daily.map((r) => ({ ...r, revenue: 1000, cash_in: 1000 }));
    expect(run('retail', [['AS cash_in', normal]]).insights.filter((i) => i.kind === 'sales_anomaly')).toHaveLength(0);
  });

  test('discounts: the cashier giving far more than the others is flagged', () => {
    const r = run('retail', [['COALESCE(u.full_name', [
      { user_id: 1, name: 'علا', n: 50, discount: 900, gross: 5000, heavy: 3 },
      { user_id: 2, name: 'مازن', n: 60, discount: 100, gross: 6000, heavy: 0 },
    ]]]);
    const d = r.insights.filter((i) => i.kind === 'discount_anomaly');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ id: 'discount-anomaly:1', severity: 'warning' });
    expect(d[0].data.heavyInvoices).toBe(3);
  });

  test('cash flow: a big supplier bill due soon turns a positive daily flow into a forecast deficit', () => {
    const r = run('cafe_restaurant', [
      ['AS cash_in', daily.map((x) => ({ ...x, cash_in: 1000 }))],
      ['FROM shift_expenses', [{ total: 56 * 400 }]],
      ['FROM customer_payments', [{ total: 0 }]],
      ['FROM shifts', [{ cash: 3000 }]],
      ['FROM purchases', [{ id: 1, invoice_number: 'INV-9', remaining_amount: 50000, due_date: dayKey(addDays(NOW, 5)), created_at: ago(240) }]],
    ]);
    const c = r.insights.find((i) => i.kind === 'cash_flow');
    expect(c.severity).toBe('critical');
    expect(c.data.daysUntilDeficit).toBe(5);
    expect(c.why).toContain('INV-9');
  });

  test('cash flow stays quiet when the bills are covered', () => {
    const r = run('retail', [
      ['AS cash_in', daily], ['FROM shift_expenses', [{ total: 56 * 400 }]], ['FROM customer_payments', [{ total: 0 }]],
      ['FROM shifts', [{ cash: 3000 }]], ['FROM purchases', [{ id: 1, remaining_amount: 2000, due_date: dayKey(addDays(NOW, 5)), created_at: ago(1) }]],
    ]);
    expect(r.insights.filter((i) => i.kind === 'cash_flow')).toHaveLength(0);
  });
});

describe('crm pack', () => {
  const stages = [
    { stage_key: 'lead', label: 'عميل محتمل', outcome: 'open', probability: 10 },
    { stage_key: 'proposal', label: 'عرض سعر', outcome: 'open', probability: 60 },
    { stage_key: 'won', label: 'تم', outcome: 'won', probability: 100 },
    { stage_key: 'lost', label: 'خسرنا', outcome: 'lost', probability: 0 },
  ];
  const opp = (id, customer, over) => ({ id, customer_id: customer, title: `صفقة ${id}`, expected_value: 10000, stage: 'proposal', expected_close_date: null, created_at: ago(24 * 10), updated_at: ago(24), customer_name: `عميل ${customer}`, ...over });
  const opps = [
    ...[1, 2, 3].map((i) => opp(100 + i, 50 + i, { stage: 'won', created_at: ago(24 * 20), updated_at: ago(0) })), // won deals take ~20 days
    opp(1, 1, { created_at: ago(24 * 60), updated_at: ago(24 * 20) }), // old, untouched
    opp(2, 2, { expected_value: 4000 }), // fresh and actively contacted
  ];
  const leadRows = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: `ل${i}`, source: 'فيسبوك', status: i < 8 ? 'converted' : 'lost', created_at: ago(24 * 90) })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: 20 + i, name: `م${i}`, source: 'معرض', status: 'lost', created_at: ago(24 * 90) })),
    { id: 40, name: 'ياسر', phone: '010', source: 'فيسبوك', status: 'new', created_at: ago(24 * 3) },
    { id: 41, name: 'هالة', phone: '011', source: 'معرض', status: 'new', created_at: ago(24 * 3) },
  ];
  const routes = [
    ['FROM crm_interactions i', [{ id: 1, customer_id: 9, subject: 'عرض سعر', follow_up_date: dayKey(addDays(NOW, -9)), customer_name: 'شركة النور', open_value: 4000 }]],
    ['FROM crm_interactions WHERE', [1, 2, 3].map(() => ({ customer_id: 2, created_at: ago(24 * 3) }))],
    ["WHERE stage = 'won'", [{ expected_value: 10000 }]],
    ['FROM crm_opportunities o', opps],
    ['FROM crm_pipeline_stages', stages],
    ['FROM crm_leads', leadRows],
  ];

  test('a deal that went cold is flagged and a deal being worked is called close', () => {
    const r = run('crm', routes);
    const cold = r.insights.find((i) => i.id === 'deal-stalled:1');
    expect(cold.data.probability).toBeLessThan(cold.data.priorProbability * 0.7);
    expect(cold.severity).toBe('warning');
    const hot = r.insights.find((i) => i.id === 'deal-hot:2');
    expect(hot.data.probability).toBeGreaterThan(0.6);
  });

  test('lead scoring: a lead from a source that converts here is surfaced, one from a poor source is not', () => {
    const r = run('crm', routes);
    expect(ids(r)).toContain('lead:40');
    expect(ids(r)).not.toContain('lead:41');
  });

  test('an overdue follow-up with an open deal behind it is a warning', () => {
    const f = run('crm', routes).insights.find((i) => i.id === 'followup:1');
    expect(f.severity).toBe('warning');
    expect(f.data.daysLate).toBe(9);
  });
});

describe('owner digest', () => {
  test('summarises yesterday against the usual weekday and lists the top actions', () => {
    const routes = [['AS cash_in', daily], ['AS credit', daily]];
    const digest = new OwnerDigest({ db: dbOf(routes), engine: engineOf(routes), now: () => NOW }).build('retail');
    expect(digest.text).toContain('ملخص');
    expect(digest.text).toContain('-80%');
    expect(digest.text).toContain('مبيعات أمس أقل بكتير');
    expect(digest.insights).toBeGreaterThan(0);
  });

  test('says so plainly when there is nothing to act on', () => {
    const quiet = daily.map((r) => ({ ...r, revenue: 1000, cash_in: 1000, credit: 0, n: 20 }));
    const routes = [['AS cash_in', quiet], ['AS credit', quiet]];
    const digest = new OwnerDigest({ db: dbOf(routes), engine: engineOf(routes), now: () => NOW }).build('retail');
    expect(digest.text).toContain('مفيش حاجة محتاجة تدخّل');
  });
});
