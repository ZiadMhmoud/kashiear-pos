import { useCallback, useEffect, useState } from 'react';
import * as aiApi from '../api/ai.js';
import { openWhatsapp } from '../utils/whatsapp.js';
import ImpactBand from '../components/recommendations/ImpactBand.jsx';
import InsightCard from '../components/recommendations/InsightCard.jsx';
import BuyList from '../components/recommendations/BuyList.jsx';
import OrderNotice from '../components/recommendations/OrderNotice.jsx';
import MenuEngineering from '../components/recommendations/MenuEngineering.jsx';
import ForecastPanel from '../components/recommendations/ForecastPanel.jsx';
import BranchPanel from '../components/recommendations/BranchPanel.jsx';
import DigestPanel from '../components/recommendations/DigestPanel.jsx';
import { AnomalyList, DeadStockList } from '../components/recommendations/SimpleLists.jsx';
import { count } from '../components/recommendations/format.js';
import '../styles/recommendations.css';

const TABS = [
  { key: 'smart', label: 'الأولويات الذكية' },
  { key: 'reorder', label: 'ماذا أشتري' },
  { key: 'dead', label: 'أصناف راكدة' },
  { key: 'anomalies', label: 'تنبيهات غير معتادة' },
  { key: 'menu', label: 'هندسة المنيو', isNew: true },
];
const RESTAURANT = 'cafe_restaurant';

// Every number comes from the ai:* / insights:* handlers. The screen only writes when the owner taps an
// action (an order, snooze or dismiss), and an order asks for a second tap to confirm.
function RecommendationsPage({ sectorKey = 'retail', onNavigate }) {
  const [tab, setTab] = useState('smart');
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [confirmId, setConfirmId] = useState(null);
  const [unchecked, setUnchecked] = useState(() => new Set());
  const [confirmBuy, setConfirmBuy] = useState(false);
  const [menu, setMenu] = useState({ status: 'idle' }); // loaded the first time its tab opens: it reads costs, so it can be refused
  // Side panels read owner-only numbers. A refusal (or too little data) just leaves the panel out; nothing else depends on them.
  const [side, setSide] = useState({ forecast: null, branches: null, digest: null });
  const [digestBusy, setDigestBusy] = useState(false);
  // UI-only preference: the owner's own number for the daily summary. Sending stays a manual tap in WhatsApp.
  const [ownerPhone, setOwnerPhone] = useState(() => localStorage.getItem('owner_whatsapp') || '');

  const sendDigest = async () => {
    try {
      const { text } = await aiApi.getOwnerDigest({ sectorKey });
      openWhatsapp(ownerPhone, text);
    } catch (err) {
      setError(err.message || 'تعذر تجهيز الملخص');
    }
  };

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    try {
      const [reorder, dead, anomalies, smart, savings] = await Promise.all([
        aiApi.getPurchaseSuggestions(),
        aiApi.getDeadStockReport(),
        aiApi.getSalesAnomalies(),
        aiApi.getSmartInsights({ sectorKey }),
        // The saving figure is a bonus: if it fails the rest of the screen still works.
        aiApi.getMonthlySavings().catch(() => null),
      ]);
      setData({ reorder, dead, anomalies, smart, savings });
      setError('');
    } catch (err) {
      setError(err.message || 'تعذر تحميل التوصيات');
    } finally {
      setLoading(false);
    }
  }, [sectorKey]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const quiet = (promise) => promise.catch(() => null);
    Promise.all([
      sectorKey === RESTAURANT ? quiet(aiApi.getWeeklyForecast({ sectorKey })) : null,
      quiet(aiApi.getBranchComparison()),
      quiet(aiApi.getDigestSettings()),
    ]).then(([forecast, branches, digest]) => setSide({ forecast, branches, digest }));
  }, [sectorKey]);

  const changeDigest = async (next) => {
    setDigestBusy(true);
    try {
      const digest = await aiApi.setDigestSettings(next);
      setSide((d) => ({ ...d, digest }));
    } catch (err) {
      setError(err.message || 'تعذر حفظ إعدادات الملخص');
    } finally {
      setDigestBusy(false);
    }
  };

  const { reorder, dead, anomalies, smart, savings } = data;
  const insights = smart?.insights || [];
  const smartSupported = smart ? smart.supported : true;
  const tabs = TABS.filter((t) => (t.key !== 'smart' || smartSupported) && (t.key !== 'menu' || sectorKey === RESTAURANT));
  const activeTab = tabs.some((t) => t.key === tab) ? tab : 'reorder';

  useEffect(() => {
    if (activeTab !== 'menu' || menu.status !== 'idle') return;
    setMenu({ status: 'loading' });
    aiApi.getMenuEngineering()
      .then((data) => setMenu({ status: 'ok', data }))
      .catch((err) => setMenu({ status: 'error', message: err.message || 'تعذر تحميل هندسة المنيو' }));
  }, [activeTab, menu.status]);
  const counts = {
    smart: smart ? insights.length : undefined,
    reorder: reorder?.totalItemsToReorder,
    dead: dead?.totalDeadVariants,
    anomalies: anomalies?.anomaliesCount,
  };

  const removeInsight = (id) => setData((d) => ({ ...d, smart: { ...d.smart, insights: d.smart.insights.filter((x) => x.id !== id) } }));

  const hide = async (insight, call) => {
    setBusyId(insight.id);
    try {
      await call({ insightId: insight.id, kind: insight.kind });
      removeInsight(insight.id);
      setConfirmId(null);
    } catch (err) {
      setError(err.message || 'تعذر تنفيذ الطلب');
    } finally {
      setBusyId(null);
    }
  };

  const act = async (insight) => {
    if (insight.action?.kind !== 'createPurchase') {
      if (insight.action && onNavigate) onNavigate(insight.action.page);
      return;
    }
    if (confirmId !== insight.id) { setConfirmId(insight.id); return; } // first tap only asks
    setBusyId(insight.id);
    try {
      const result = await aiApi.createPurchaseDrafts({
        items: insight.action.payload.items, insightId: insight.id, impactEGP: insight.impactEGP, confidence: insight.confidence,
      });
      setNotice(result);
      setConfirmId(null);
      await load({ quiet: true });
    } catch (err) {
      setError(err.message || 'تعذر إنشاء أمر الشراء');
    } finally {
      setBusyId(null);
    }
  };

  const toggleRow = (variantId) => {
    setConfirmBuy(false);
    setUnchecked((prev) => {
      const next = new Set(prev);
      if (next.has(variantId)) next.delete(variantId); else next.add(variantId);
      return next;
    });
  };

  const submitBuy = async () => {
    if (!confirmBuy) { setConfirmBuy(true); return; }
    const items = reorder.suggestions
      .filter((s) => s.variantId && s.suggestedQuantity > 0 && !unchecked.has(s.variantId))
      .map((s) => ({ variantId: s.variantId, quantity: s.suggestedQuantity }));
    setBusyId('buy');
    try {
      setNotice(await aiApi.createPurchaseDrafts({ items }));
      setConfirmBuy(false);
      await load({ quiet: true });
    } catch (err) {
      setError(err.message || 'تعذر إنشاء أوامر الشراء');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rec-page">
      <div className="rec-inner">
        <header className="rec-header">
          <div className="rec-header-text">
            <h1>التوصيات الذكية</h1>
            <p>اقتراحات محسوبة من مبيعاتك ومخزونك الفعلي. كل توصية ليها زر تنفيذ، وأي تغيير بيتأكد منك الأول.</p>
          </div>
          <div className="rec-actions">
            <input
              className="rec-phone" inputMode="tel" placeholder="رقم واتساب صاحب المحل" aria-label="رقم واتساب صاحب المحل"
              value={ownerPhone}
              onChange={(e) => { setOwnerPhone(e.target.value); localStorage.setItem('owner_whatsapp', e.target.value); }}
            />
            <button type="button" className="rec-btn rec-btn--glass" onClick={sendDigest} disabled={!ownerPhone.trim()}>ملخص اليوم على واتساب</button>
            <button type="button" className="rec-btn rec-btn--primary" onClick={() => load()} disabled={loading}>
              {loading ? 'جارٍ التحديث...' : 'تحديث'}
            </button>
          </div>
        </header>

        {error && <p className="rec-error" role="alert">{error}</p>}
        {notice && <OrderNotice result={notice} onClose={() => setNotice(null)} />}

        {!loading && smart && <ImpactBand savings={savings} insights={insights} />}

        <div className="rec-segments-wrap">
          <div className="rec-segments" role="tablist" aria-label="أقسام التوصيات">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={activeTab === t.key}
                className={`rec-segment${activeTab === t.key ? ' is-active' : ''}`}
                onClick={() => setTab(t.key)}
              >
                {t.label}
                {t.isNew ? <span className="rec-count rec-count--new">جديد</span> : counts[t.key] != null && <span className="rec-count">{count(counts[t.key])}</span>}
              </button>
            ))}
          </div>
        </div>

        <div className="rec-body">
          <main className="rec-main">
            {!loading && activeTab === 'smart' && smart && (
              <>
                <p className="rec-muted">كل بند محسوب من توقع الطلب على مبيعاتك الفعلية. لما بيانات الصنف تكون قليلة، الثقة بتقل وبنقولك ده صراحة.</p>
                {insights.length === 0 && <p className="rec-empty">مفيش حاجة محتاجة تدخّل دلوقتي.</p>}
                <ul className="rec-cards">
                  {insights.map((i) => (
                    <InsightCard
                      key={i.id}
                      insight={i}
                      busy={busyId === i.id}
                      confirming={confirmId === i.id}
                      onAct={act}
                      onCancel={() => setConfirmId(null)}
                      onSnooze={(x) => hide(x, aiApi.snoozeInsight)}
                      onDismiss={(x) => hide(x, aiApi.dismissInsight)}
                    />
                  ))}
                </ul>
              </>
            )}

            {!loading && activeTab === 'reorder' && reorder && (
              <BuyList
                reorder={reorder}
                unchecked={unchecked}
                onToggle={toggleRow}
                onSubmit={submitBuy}
                onCancel={() => setConfirmBuy(false)}
                confirming={confirmBuy}
                busy={busyId === 'buy'}
              />
            )}

            {!loading && activeTab === 'dead' && dead && <DeadStockList dead={dead} />}
            {!loading && activeTab === 'anomalies' && anomalies && <AnomalyList anomalies={anomalies} />}

            {activeTab === 'menu' && menu.status === 'ok' && <MenuEngineering menu={menu.data} onNavigate={onNavigate} />}
            {activeTab === 'menu' && menu.status === 'error' && <p className="rec-error" role="alert">{menu.message}</p>}
            {activeTab === 'menu' && (menu.status === 'idle' || menu.status === 'loading') && <p className="rec-muted">جارٍ التحميل...</p>}

            {loading && <p className="rec-muted">جارٍ التحميل...</p>}
          </main>
          <aside className="rec-aside">
            {side.forecast?.ready && <ForecastPanel week={side.forecast} />}
            {side.forecast && !side.forecast.ready && (
              <section className="rec-card rec-panel" aria-label="توقع الأسبوع الجاي">
                <h2>توقع الأسبوع الجاي</h2>
                <p className="rec-muted">محتاج على الأقل {count(side.forecast.needed)} يوم فيهم مبيعات عشان نتوقع الأسبوع بشكل يُعتمد عليه. عندك دلوقتي {count(side.forecast.activeDays)} يوم.</p>
              </section>
            )}
            {side.branches?.ready && <BranchPanel view={side.branches} />}
            {side.digest && <DigestPanel settings={side.digest} busy={digestBusy} onChange={changeDigest} />}
          </aside>
        </div>
      </div>
    </section>
  );
}

export default RecommendationsPage;
