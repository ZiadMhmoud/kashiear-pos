import { useCallback, useEffect, useState } from 'react';
import * as appApi from '../api/app.js';
import '../styles/updates.css';

const STATUS_LABELS = {
  idle: 'جاهز للتحقق',
  checking: 'جاري التحقق من التحديثات',
  downloading: 'يتم تنزيل تحديث جديد',
  downloaded: 'التحديث جاهز للتثبيت',
  'up-to-date': 'أنت تستخدم أحدث إصدار',
  error: 'تعذر التحقق من التحديثات',
};

function formatReleaseDate(value) {
  if (!value) return 'تاريخ النشر غير متاح';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'تاريخ النشر غير متاح';
  return new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium' }).format(date);
}

function UpdatesPage({ embedded = false }) {
  const [status, setStatus] = useState(null);
  const [releases, setReleases] = useState([]);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [releaseError, setReleaseError] = useState('');
  const [actionError, setActionError] = useState('');

  const loadReleases = useCallback(async (refresh = false) => {
    if (!appApi.getAppReleaseHistory.isAvailable()) {
      setReleaseError('سجل التحديثات متاح داخل نسخة التطبيق المثبتة فقط.');
      return;
    }
    setLoadingReleases(true);
    setReleaseError('');
    try {
      const history = await appApi.getAppReleaseHistory(refresh);
      setReleases(Array.isArray(history) ? history : []);
    } catch (error) {
      setReleaseError(error.message || 'تعذر تحميل سجل التحديثات من GitHub.');
    } finally {
      setLoadingReleases(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};

    if (appApi.onAppUpdateStatus.isAvailable()) {
      unsubscribe = appApi.onAppUpdateStatus((nextStatus) => {
        if (active) setStatus(nextStatus);
      });
    }
    if (appApi.getAppUpdateStatus.isAvailable()) {
      appApi.getAppUpdateStatus()
        .then((currentStatus) => {
          if (active) setStatus(currentStatus);
        })
        .catch((error) => {
          if (active) setActionError(error.message || 'تعذر قراءة حالة التحديث.');
        });
    }
    loadReleases();

    return () => {
      active = false;
      unsubscribe();
    };
  }, [loadReleases]);

  async function checkForUpdates() {
    setActionError('');
    try {
      const nextStatus = await appApi.checkForAppUpdate();
      if (nextStatus) setStatus(nextStatus);
    } catch (error) {
      setActionError(error.message || 'تعذر بدء فحص التحديث.');
    }
  }

  async function installUpdate() {
    if (!window.confirm('سيتم إغلاق التطبيق وتثبيت التحديث. احفظ عملك أولًا، ثم أكّد إعادة التشغيل.')) return;
    setActionError('');
    try {
      await appApi.installAppUpdate();
    } catch (error) {
      setActionError(error.message || 'تعذر تثبيت التحديث.');
    }
  }

  const updateState = status?.state || 'idle';
  const isChecking = updateState === 'checking';
  const isDownloading = updateState === 'downloading';
  const isDownloaded = updateState === 'downloaded';

  return (
    <section className={`updates-page${embedded ? ' updates-page--embedded' : ''}`} aria-labelledby="updates-title">
      <header className="updates-page-header">
        <div>
          <span className="updates-eyebrow">FOX.CLOUD</span>
          {embedded
            ? <h2 id="updates-title" className="updates-embedded-title">تحديثات Fox</h2>
            : <h1 id="updates-title">تحديثات Fox</h1>}
          <p>سجل الإصدارات وحالة التحديث على هذا الجهاز.</p>
        </div>
        <button
          type="button"
          className="updates-secondary-btn"
          onClick={() => loadReleases(true)}
          disabled={loadingReleases}
        >
          {loadingReleases ? 'جاري التحديث…' : 'تحديث السجل'}
        </button>
      </header>

      <section className="updates-status-card" aria-live="polite">
        <div className="updates-status-copy">
          <span className={`updates-status-indicator is-${updateState}`} aria-hidden="true" />
          <div>
            <h2>{STATUS_LABELS[updateState] || STATUS_LABELS.error}</h2>
            <p>
              الإصدار المثبت: <strong>{status?.currentVersion || 'جارٍ التحقق…'}</strong>
              {status?.availableVersion && (
                <> · الإصدار الجديد: <strong>{status.availableVersion}</strong></>
              )}
            </p>
          </div>
        </div>
        <div className="updates-status-actions">
          {isDownloaded ? (
            <button type="button" className="updates-primary-btn" onClick={installUpdate}>
              تثبيت وإعادة التشغيل
            </button>
          ) : (
            <button
              type="button"
              className="updates-primary-btn"
              onClick={checkForUpdates}
              disabled={isChecking || status?.supported === false}
            >
              {isChecking ? 'جاري الفحص…' : 'تحقق من وجود تحديث'}
            </button>
          )}
        </div>
        {isDownloading && (
          <div className="updates-progress" role="progressbar" aria-valuenow={status?.percent || 0} aria-valuemin="0" aria-valuemax="100">
            <div style={{ width: `${status?.percent || 0}%` }} />
            <span>{status?.percent || 0}%</span>
          </div>
        )}
        {status?.supported === false && (
          <p className="updates-note">
            التحديث التلقائي غير متاح لنوع التثبيت الحالي. يظل سجل الإصدارات متاحًا هنا.
          </p>
        )}
        {(status?.error || actionError) && (
          <p className="updates-error" role="alert">{actionError || status.error}</p>
        )}
      </section>

      <div className="updates-history-heading">
        <div>
          <h2>الإصدارات المنشورة</h2>
          <p>التحديثات المنشورة على GitHub لهذا التطبيق.</p>
        </div>
        <span className="updates-count">{releases.length} إصدار</span>
      </div>

      {releaseError && (
        <div className="updates-empty updates-empty--error" role="alert">
          <p>{releaseError}</p>
          <button type="button" className="updates-secondary-btn" onClick={() => loadReleases(true)}>
            حاول مرة أخرى
          </button>
        </div>
      )}

      {!releaseError && loadingReleases && releases.length === 0 && (
        <div className="updates-empty" role="status">جاري تحميل سجل الإصدارات…</div>
      )}

      {!releaseError && !loadingReleases && releases.length === 0 && (
        <div className="updates-empty">لا توجد إصدارات منشورة حتى الآن.</div>
      )}

      <div className="updates-release-list">
        {releases.map((release) => {
          const isInstalled = release.version === status?.currentVersion;
          return (
            <article className="updates-release-card" key={release.tag}>
              <div className="updates-release-heading">
                <div>
                  <h3>{release.name}</h3>
                  <span className="updates-release-version">{release.tag}</span>
                </div>
                <div className="updates-release-meta">
                  {isInstalled && <span className="updates-installed-badge">مثبت على هذا الجهاز</span>}
                  <time dateTime={release.publishedAt || undefined}>{formatReleaseDate(release.publishedAt)}</time>
                </div>
              </div>
              <p className="updates-release-notes">
                {release.notes || 'لم تُرفق ملاحظات لهذا الإصدار.'}
              </p>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default UpdatesPage;
