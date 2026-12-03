import { count } from './format.js';

const HOURS = [6, 7, 8, 9, 10, 11, 12];
const dayLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
const hourLabel = (h) => `${count(h)}:٠٠ ${h < 12 ? 'صباحًا' : 'ظهرًا'}`;

// Side panel: the morning summary notification. It tells the owner the summary is ready; the WhatsApp send stays one tap.
function DigestPanel({ settings, busy, onChange }) {
  return (
    <section className="rec-card rec-panel" aria-label="الملخص الصباحي">
      <h2>الملخص الصباحي على واتساب</h2>
      <label className="rec-setting">
        نبّهني بالملخص كل يوم
        <input type="checkbox" className="rec-switch" checked={settings.enabled} disabled={busy} onChange={(e) => onChange({ enabled: e.target.checked, hour: settings.hour })} />
      </label>
      <label className="rec-setting">
        الساعة
        <select className="rec-select" value={settings.hour} disabled={busy || !settings.enabled} onChange={(e) => onChange({ enabled: settings.enabled, hour: Number(e.target.value) })}>
          {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
        </select>
      </label>
      <p className="rec-muted">
        أهم ٣ أولويات مع أثرها بالجنيه. الإشعار بيفتح صفحة التوصيات، وبتبعت الملخص على واتساب بضغطة منك.
        {' '}{settings.lastSentOn ? `آخر إشعار: ${dayLabel(settings.lastSentOn)}.` : 'لسه ما اتبعتش إشعار.'}
      </p>
    </section>
  );
}

export default DigestPanel;
