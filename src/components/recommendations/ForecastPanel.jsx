import { count } from './format.js';

const shortDay = (name) => name.replace(/^ال/, '');

// Side panel: expected orders for each of the next seven days as bars. The busiest days are the only red bars.
function ForecastPanel({ week }) {
  const top = Math.max(...week.days.map((d) => d.expectedOrders), 1);
  const staff = week.days.filter((d) => d.suggestedStaff != null);
  const busyStaff = staff.filter((d) => d.level === 'busy');
  const calm = staff.filter((d) => d.level !== 'busy');
  const crewNote = busyStaff.length && calm.length
    ? ` المقترح حوالي ${count(Math.max(...busyStaff.map((d) => d.suggestedStaff)))} عمالة في الأيام دي مقابل ${count(Math.min(...calm.map((d) => d.suggestedStaff)))} في الأيام الهادية (اقتراح تقريبي).`
    : '';

  return (
    <section className="rec-card rec-panel" aria-label="توقع الأسبوع الجاي">
      <div className="rec-panel-head">
        <h2>توقع الأسبوع الجاي</h2>
        <span className="rec-muted">عدد الطلبات المتوقع كل يوم</span>
      </div>
      <div className="rec-chart" role="img" aria-label="رسم أعمدة لتوقع الطلبات لكل يوم من الأسبوع الجاي">
        {week.days.map((d) => (
          <div key={d.date} className="rec-chart-col">
            <span className="rec-chart-value">{count(d.expectedOrders)}</span>
            <span className={`rec-chart-bar${d.level === 'busy' ? ' is-busy' : ''}`} style={{ height: `${Math.max(10, Math.round((d.expectedOrders / top) * 100))}%` }} />
          </div>
        ))}
      </div>
      <div className="rec-chart-days">
        {week.days.map((d) => <span key={d.date}>{shortDay(d.weekday)}</span>)}
      </div>
      <p className="rec-hint">
        {week.peak
          ? <>{week.peak.days.join(' و')} أعلى من متوسط الأسبوع بـ <strong>{count(week.peak.liftPct)}٪</strong>.{crewNote}</>
          : <>الأسبوع متوازن، مفيش يوم أزحم من غيره بشكل واضح.</>}
        {week.confidence < 0.6 && ' البيانات لسه قليلة فالأرقام تقريبية.'}
      </p>
    </section>
  );
}

export default ForecastPanel;
