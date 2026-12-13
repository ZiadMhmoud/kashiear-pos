import { useEffect, useState } from 'react';
import { getConnectionState } from '../api/license.js';

// Device clock vs the licence server's UTC. Beyond this the clock was set wrong (or back) on purpose or by mistake.
const MAX_SKEW_MS = 15 * 60_000;
const CHECK_MS = 30_000;

function describe(skewMs) {
  const minutes = Math.round(Math.abs(skewMs) / 60_000);
  const span = minutes >= 1440 ? `${Math.round(minutes / 1440)} يوم` : minutes >= 60 ? `${Math.round(minutes / 60)} ساعة` : `${minutes} دقيقة`;
  return `ساعة جهازك ${skewMs < 0 ? 'متأخرة' : 'متقدمة'} حوالي ${span} عن الوقت الحقيقي.`;
}

// Blocks the screen until the device clock is fixed; disappears by itself once it matches again.
function ClockSkewGuard() {
  const [skewMs, setSkewMs] = useState(null);

  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const state = await getConnectionState();
        if (alive) setSkewMs(Number.isFinite(state?.clockSkewMs) ? state.clockSkewMs : null);
      } catch { /* no answer means no verdict; the licence lock handles real failures */ }
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  if (skewMs == null || Math.abs(skewMs) <= MAX_SKEW_MS) return null;

  return (
    <div className="license-modal-backdrop" role="alertdialog" aria-modal="true" aria-labelledby="clock-skew-title">
      <div className="license-modal-card">
        <div className="license-modal-header">
          <div className="license-modal-icon-badge"><span>🕒</span></div>
          <div className="license-modal-title-wrap">
            <h3 id="clock-skew-title" className="license-modal-title">راجع على ساعة الجهاز</h3>
            <p className="license-modal-subtitle">لمتابعة سير العمل ونجاح العمليات</p>
          </div>
        </div>
        <div className="license-modal-content">
          <div className="license-modal-error"><span>⚠️</span><span>{describe(skewMs)}</span></div>
          <p className="hwid-help-note">
            اضبط التاريخ والوقت والمنطقة الزمنية في ويندوز (الإعدادات ← الوقت واللغة) على الوضع التلقائي، وهتختفي الرسالة دي لوحدها ويكمّل الشغل.
          </p>
        </div>
      </div>
    </div>
  );
}

export default ClockSkewGuard;
