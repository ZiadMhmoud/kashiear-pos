const { median } = require('./stats');
const { dayKey, addDays } = require('./demandModel');

const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const ICON = { critical: '🔴', warning: '🟠', info: '🔵' };
const money = (n) => Math.round(n).toLocaleString('ar-EG');

// The owner's morning message: yesterday in numbers against the same weekday, then the few things worth acting on today.
// It only builds the text; sending is the owner's own tap on a wa.me link (no WhatsApp API involved).
class OwnerDigest {
  #db;
  #engine;
  #now;
  #exclude;

  // exclude: returns the ids the owner dismissed or snoozed, so the digest never repeats a card they already hid.
  constructor({ db, engine, now = () => new Date(), exclude = () => [] }) {
    this.#exclude = exclude;
    this.#db = db;
    this.#engine = engine;
    this.#now = now;
  }

  build(sectorKey, { top = 3 } = {}) {
    const now = this.#now();
    const yesterday = addDays(now, -1);
    const key = dayKey(yesterday);
    const rows = this.#db.prepare(`
      SELECT date(created_at, 'localtime') AS d, SUM(total_amount) AS revenue, COUNT(*) AS n,
             SUM(CASE WHEN payment_method = 'credit' THEN total_amount ELSE 0 END) AS credit
      FROM sales WHERE date(created_at, 'localtime') >= ? GROUP BY d
    `).all(dayKey(addDays(now, -56)));
    const y = rows.find((r) => r.d === key);
    const same = rows.filter((r) => r.d !== key && new Date(`${r.d}T00:00:00`).getDay() === yesterday.getDay()).map((r) => Number(r.revenue));

    const lines = [`*ملخص ${DAYS_AR[yesterday.getDay()]} ${key}*`];
    if (y) {
      lines.push(`• المبيعات: ${money(y.revenue)} ج.م من ${y.n} فاتورة (متوسط الفاتورة ${money(Number(y.revenue) / y.n)})`);
      if (same.length >= 3) {
        const base = median(same);
        if (base > 0) lines.push(`• مقارنة بنفس اليوم المعتاد (${money(base)}): ${Number(y.revenue) >= base ? '+' : '-'}${Math.abs(Math.round(((Number(y.revenue) - base) / base) * 100))}%`);
      }
      if (Number(y.credit) > 0) lines.push(`• منها آجل: ${money(y.credit)} ج.م`);
    } else {
      lines.push('• مفيش مبيعات متسجلة امبارح.');
    }

    const result = this.#engine.run(sectorKey, { limit: 30, exclude: this.#exclude() });
    const pick = result.insights.slice(0, top);
    if (pick.length) {
      lines.push('', '*أهم حاجات النهارده:*');
      for (const i of pick) lines.push(`${ICON[i.severity]} ${i.title}`);
      const more = result.insights.length - pick.length;
      if (more > 0) lines.push(`... و${more} توصية تانية في صفحة التوصيات`);
    } else {
      lines.push('', 'مفيش حاجة محتاجة تدخّل النهارده ✅');
    }
    return { text: lines.join('\n'), yesterdayRevenue: y ? Number(y.revenue) : 0, insights: pick.length };
  }
}

module.exports = { OwnerDigest };
