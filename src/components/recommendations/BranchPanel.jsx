import { count, money } from './format.js';

const HIGH_RATIO = 1.5; // a branch is flagged when its waste share is this many times the other branches' average

// Side panel: waste cost as a share of takings, branch by branch. Only the clearly worst branch turns red.
function BranchPanel({ view }) {
  const rows = view.branches.filter((b) => b.id != null);
  const measured = rows.filter((b) => b.wastePct != null);
  const top = Math.max(...measured.map((b) => b.wastePct), 0);
  const worst = measured.find((b) => b.wastePct === top);
  const others = measured.filter((b) => b !== worst);
  const othersAvg = others.length ? others.reduce((s, b) => s + b.wastePct, 0) / others.length : 0;
  const flagged = top > 0 && others.length > 0 && (othersAvg === 0 || top >= othersAvg * HIGH_RATIO) ? worst : null;

  return (
    <section className="rec-card rec-panel" aria-label="مقارنة الفروع">
      <div className="rec-panel-head">
        <h2>مقارنة الفروع</h2>
        <span className="rec-muted">الهالك كنسبة من المبيعات في آخر {count(view.periodDays)} يوم</span>
      </div>
      {rows.map((b) => (
        <div key={b.id} className="rec-branch">
          <div className="rec-branch-row">
            <span className="rec-branch-name">{b.name}</span>
            <span className={`rec-branch-val${b === flagged ? ' is-high' : ''}`}>{b.wastePct == null ? '—' : `${count(b.wastePct)}٪`}</span>
          </div>
          <span className="rec-bar" aria-hidden="true">
            <span className={b === flagged ? 'is-high' : ''} style={{ width: `${top > 0 && b.wastePct != null ? Math.max(3, Math.round((b.wastePct / top) * 100)) : 0}%` }} />
          </span>
          <span className="rec-muted">مبيعات {money(b.revenue)} ج.م</span>
        </div>
      ))}
      <p className="rec-muted">
        {top === 0
          ? 'لسه مفيش هالك متسجّل في الفروع، وكل نسبة بتظهر أول ما يتسجّل.'
          : flagged
            ? `${flagged.name} نسبة الهالك فيه أعلى من متوسط باقي الفروع. راجع إيه الأصناف اللي بتتسجل هالك فيه.`
            : 'نسب الهالك متقاربة بين الفروع.'}
      </p>
    </section>
  );
}

export default BranchPanel;
