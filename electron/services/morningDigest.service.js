// Every morning the admins get one notification with yesterday's takings and how many things need a decision.
// The WhatsApp text itself stays a manual tap on the recommendations page (wa.me cannot send by itself).
const { db } = require('../database/db');
const SettingsRepository = require('../repositories/settings.repository');
const notifications = require('./notifications.service');
const recommendationsService = require('./recommendations.service');
const { InsightEngine } = require('./intelligence/insights/InsightEngine');
const { OwnerDigest } = require('./intelligence/insights/OwnerDigest');
const { requireAdmin } = require('./auth.service');

const DEFAULT_HOUR = 8;
const MIN_HOUR = 6;
const MAX_HOUR = 12;
const HOUR_KEY = 'morning_digest_hour';
const NOTIFIED_KEY = 'morning_digest_notified_on';
const OFF_KEY = 'morning_digest_enabled';
const money = (n) => Math.round(n).toLocaleString('ar-EG');
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const hourSetting = () => {
  const n = Number(SettingsRepository.get(HOUR_KEY));
  return Number.isInteger(n) && n >= MIN_HOUR && n <= MAX_HOUR ? n : DEFAULT_HOUR;
};

// What the screen shows and changes: on/off, the hour it is raised from, and the day it last was.
function getDigestSettings() {
  requireAdmin();
  return { enabled: SettingsRepository.get(OFF_KEY) !== '0', hour: hourSetting(), lastSentOn: SettingsRepository.get(NOTIFIED_KEY) || null };
}

function setDigestSettings({ enabled, hour } = {}) {
  requireAdmin();
  if (typeof enabled !== 'boolean') throw new Error('حالة الملخص غير صالحة');
  const h = Number(hour);
  if (!Number.isInteger(h) || h < MIN_HOUR || h > MAX_HOUR) throw new Error('ساعة الملخص غير صالحة');
  SettingsRepository.set(OFF_KEY, enabled ? '1' : '0');
  SettingsRepository.set(HOUR_KEY, String(h));
  return getDigestSettings();
}

function notifyMorningDigest(now = new Date()) {
  const today = localDay(now);
  if (SettingsRepository.get(OFF_KEY) === '0' || now.getHours() < hourSetting() || SettingsRepository.get(NOTIFIED_KEY) === today) return null;

  const digest = new OwnerDigest({ db, engine: new InsightEngine({ db, now: () => now }), now: () => now, exclude: () => recommendationsService.hiddenInsightIds({ now }) });
  const { yesterdayRevenue, insights } = digest.build(SettingsRepository.get('business_type') || '');
  const parts = [yesterdayRevenue > 0 ? `مبيعات امبارح ${money(yesterdayRevenue)} ج.م` : 'مفيش مبيعات متسجلة امبارح'];
  parts.push(insights ? `و${insights} حاجات محتاجة قرارك النهارده` : 'ومفيش حاجة محتاجة تدخّل');

  const admins = db.prepare("SELECT id FROM users WHERE role = 'admin' AND is_active = 1").all();
  let sent = 0;
  for (const admin of admins) {
    const notification = notifications.notify({
      userId: admin.id,
      type: 'info',
      title: 'ملخص الصبح جاهز',
      message: `${parts.join('، ')}. افتح التوصيات وابعت الملخص على واتساب.`,
      linkPage: 'recommendations',
      dedupeKey: `morning-digest:${today}`,
    });
    if (notification) sent += 1;
  }
  if (sent) SettingsRepository.set(NOTIFIED_KEY, today);
  return sent;
}

module.exports = { notifyMorningDigest, getDigestSettings, setDigestSettings };
