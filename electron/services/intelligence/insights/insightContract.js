// One shape for every smart suggestion in every sector, so the UI renders them all the same way.
const SEVERITIES = ['critical', 'warning', 'info'];
const SEVERITY_WEIGHT = { critical: 3, warning: 2, info: 1 };
// An action with a kind does something on its own (the screen calls the matching handler); without one it only opens a page.
const ACTION_KINDS = ['createPurchase'];

function normalizeAction(a) {
  const out = { page: String(a.page), label: String(a.label) };
  if (a.kind) {
    if (!ACTION_KINDS.includes(a.kind)) throw new Error(`bad action kind: ${a.kind}`);
    out.kind = a.kind;
    out.payload = a.payload || {};
  }
  return out;
}

function makeInsight(raw) {
  const i = raw || {};
  if (!i.id || !i.sector || !i.kind) throw new Error('insight needs id, sector, kind');
  if (!SEVERITIES.includes(i.severity)) throw new Error(`bad severity: ${i.severity}`);
  if (!i.title || !i.why) throw new Error('insight needs title and why');
  const impact = Number(i.impactEGP);
  const confidence = Number(i.confidence);
  if (!Number.isFinite(impact) || impact < 0) throw new Error('impactEGP must be >= 0');
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new Error('confidence must be 0..1');
  return {
    id: String(i.id),
    sector: String(i.sector),
    kind: String(i.kind),
    severity: i.severity,
    title: String(i.title),
    why: String(i.why),
    impactEGP: Math.round(impact),
    confidence: Number(confidence.toFixed(2)),
    action: i.action ? normalizeAction(i.action) : null,
    data: i.data || {},
  };
}

// Money at stake x how bad x how sure we are: a certain small loss can rank under a likely big one.
const priorityOf = (ins) => ins.impactEGP * SEVERITY_WEIGHT[ins.severity] * ins.confidence;

module.exports = { makeInsight, priorityOf, SEVERITIES };
