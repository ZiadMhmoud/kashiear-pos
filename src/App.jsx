import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { prefetchLikelyNext, recordTransition } from './lib/pagePrefetch.js';
import LoginPage from './pages/LoginPage.jsx';
import InitialSetupPage from './pages/InitialSetupPage.jsx';
import ForcePasswordChangePage from './pages/ForcePasswordChangePage.jsx';
import Sidebar from './components/Sidebar.jsx';
import POSPage from './pages/POSPage.jsx';
import ReturnsPage from './pages/ReturnsPage.jsx';
import ProfileModal from './components/ProfileModal.jsx';
import ReviewModal from './components/ReviewModal.jsx';
import NotificationToast from './components/NotificationToast.jsx';
import RateLimitNotice from './components/RateLimitNotice.jsx';
import ConnectionBadge from './components/ConnectionBadge.jsx';
import LicenseLockScreen from './components/LicenseLockScreen.jsx';
import LicenseBanner from './components/LicenseBanner.jsx';
import ClockSkewGuard from './components/ClockSkewGuard.jsx';
import LicenseCertificateModal from './components/LicenseCertificateModal.jsx';
import { UserProvider, useUser } from './contexts/UserContext.jsx';
import { SettingsProvider, useSettings } from './contexts/SettingsContext.jsx';
import { BusinessProfileProvider, useBusinessProfile } from './contexts/BusinessProfileContext.jsx';
import { NotificationsProvider } from './contexts/NotificationsContext.jsx';
import { MobileScannerProvider } from './contexts/MobileScannerContext.jsx';
import ThreeLoadingScreen from './components/ThreeLoadingScreen.jsx';
import { isBusinessProfilePageEnabled } from './utils/businessProfilePages.js';
import PageTutorial from './components/PageTutorial.jsx';
import { canAccessPage, isAdminUser, resolveRoutePageFromLocation } from './utils/accessControl.js';
import useRealtimeSync from './hooks/useRealtimeSync.js';
import usePageHistory from './hooks/usePageHistory.js';
import NavToolbar from './components/NavToolbar.jsx';
import { queryClient } from './queryClient.js';
import * as inventoryApi from './api/inventory.js';
import * as licenseApi from './api/license.js';
import useIdleLogout from './hooks/useIdleLogout.js';
import IdleLockScreen from './components/IdleLockScreen.jsx';
import * as authApi from './api/auth.js';
import LegalQuickSearch from './components/legal/LegalQuickSearch.jsx';
import { releaseBrandForSector } from './lib/theme.js';
import LegalFeedbackHost from './components/legal/legalFeedback.jsx';
import * as notificationsApi from './api/notifications.js';
import PageErrorBoundary from './components/system/PageErrorBoundary.jsx';
import UnauthorizedPage from './components/system/UnauthorizedPage.jsx';

// التحميل الكسول للصفحات الإدارية لتسريع فتح البرنامج وتقليل حجم الحزمة الأولى
const TodayPage = lazy(() => import('./pages/TodayPage.jsx'));
const ProductsPage = lazy(() => import('./pages/ProductsPage.jsx'));
const MenuPage = lazy(() => import('./pages/MenuPage.jsx'));
const InventoryManagementPage = lazy(() => import('./pages/InventoryManagementPage.jsx'));
const AppointmentsPage = lazy(() => import('./pages/AppointmentsPage.jsx'));
const CRMPage = lazy(() => import('./pages/CRMPage.jsx'));
const ReportsPage = lazy(() => import('./pages/ReportsPage.jsx'));
const RecommendationsPage = lazy(() => import('./pages/RecommendationsPage.jsx'));
const CustomersEntry = lazy(() => import('./pages/CustomersEntry.jsx'));
const SuppliersPage = lazy(() => import('./pages/SuppliersPage.jsx'));
const ShiftsPage = lazy(() => import('./pages/ShiftsPage.jsx'));
const UsersPage = lazy(() => import('./pages/UsersPage.jsx'));
const AttendancePage = lazy(() => import('./pages/AttendancePage.jsx'));
const LeavesPage = lazy(() => import('./pages/LeavesPage.jsx'));
const SettingsPage = lazy(() => import('./pages/SettingsPage.jsx'));
const ProfilePage = lazy(() => import('./pages/ProfilePage.jsx'));
const KitchenDisplayPage = lazy(() => import('./pages/KitchenDisplayPage.jsx'));
const ReservationsPage = lazy(() => import('./pages/ReservationsPage.jsx'));
const DeliveryInboxPage = lazy(() => import('./pages/DeliveryInboxPage.jsx'));
const FoodCostPage = lazy(() => import('./pages/FoodCostPage.jsx'));
const WastePage = lazy(() => import('./pages/WastePage.jsx'));
const BatchesPage = lazy(() => import('./pages/BatchesPage.jsx'));
const SubscriptionsPage = lazy(() => import('./pages/SubscriptionsPage.jsx'));
const VehiclesPage = lazy(() => import('./pages/VehiclesPage.jsx'));
const WorkOrdersPage = lazy(() => import('./pages/WorkOrdersPage.jsx'));
const MaintenanceRemindersPage = lazy(() => import('./pages/MaintenanceRemindersPage.jsx'));
const WorkshopReportsPage = lazy(() => import('./pages/WorkshopReportsPage.jsx'));
const GymTrainingPage = lazy(() => import('./pages/GymTrainingPage.jsx'));
const GymGatePage = lazy(() => import('./pages/GymGatePage.jsx'));
const GymCheckoutPage = lazy(() => import('./pages/GymCheckoutPage.jsx'));const GymAttendancePage = lazy(() => import('./pages/GymAttendancePage.jsx'));
const CommissionsPage = lazy(() => import('./pages/CommissionsPage.jsx'));
const EnterpriseManagementPage = lazy(() => import('./pages/EnterpriseManagementPage.jsx'));
const RolesPage = lazy(() => import('./pages/RolesPage.jsx'));
const SalariesPage = lazy(() => import('./pages/SalariesPage.jsx'));
const WebhooksPage = lazy(() => import('./pages/WebhooksPage.jsx'));
const CasesPage = lazy(() => import('./pages/CasesPage.jsx'));
const CourtsPage = lazy(() => import('./pages/CourtsPage.jsx'));
const SalonPage = lazy(() => import('./pages/SalonPage.jsx'));
const UpdatesPage = lazy(() => import('./pages/UpdatesPage.jsx'));

function AppContent() {
  useRealtimeSync();
  const { currentUser, setCurrentUser, logout, setupRequired, setupStatus, loadingSession } = useUser();
  const { configuration, isModuleEnabled } = useBusinessProfile();
  const { settings } = useSettings();
  const profileKey = configuration?.profile?.key || settings?.business_type || settings?.onboarding_sector || 'retail';
  const defaultPage = profileKey === 'law_firm' ? 'today' : profileKey === 'crm' ? 'crm' : 'pos';
  const [activePage, setActivePage] = useState(() => resolveRoutePageFromLocation(window.location) || defaultPage);
  const history = usePageHistory(activePage, setActivePage);
  const [reloadKey, setReloadKey] = useState(0); // تحديث الصفحة الحالية: إعادة تركيبها + إعادة جلب بياناتها (من غير ما نعيد تحميل التطبيق كله)
  const reloadPage = useCallback(() => {
    queryClient.invalidateQueries();
    setReloadKey((k) => k + 1);
  }, []);
  const prevDefaultPageRef = useRef(defaultPage);
  const [caseToOpen, setCaseToOpen] = useState(null);
  const [openNewCaseOnLoad, setOpenNewCaseOnLoad] = useState(false);
  const [appointmentsTab, setAppointmentsTab] = useState('appointments');
  const [inventoryTab, setInventoryTab] = useState('branches'); // set by the spare parts POS shortcuts (stock / stock count)
  const [gymIntent, setGymIntent] = useState(null); // set by the gym members directory to open a member in the subscriptions hub
  const [memberIntent, setMemberIntent] = useState(null); // opens a specific member's profile in the gym members directory (e.g. from the gate)
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [licenseStatus, setLicenseStatus] = useState(null);
  const [licenseError, setLicenseError] = useState('');
  const [activeCertificate, setActiveCertificate] = useState(null);
  const navigateToPage = useCallback((page, options = {}) => {
    setCaseToOpen(page === 'cases' ? options.caseId || null : null);
    setOpenNewCaseOnLoad(page === 'cases' && options.createCase === true);
    setAppointmentsTab(page === 'appointments' && options.tab ? options.tab : 'appointments');
    setInventoryTab(page === 'branches' && options.tab ? options.tab : 'branches');
    setGymIntent(page === 'gym-checkout' ? options.gymIntent || null : null);
    setMemberIntent(page === 'customers' ? options.memberIntent || null : null);
    setActivePage(page);
  }, []);

  const goHome = useCallback(() => {
    navigateToPage(defaultPage);
    try {
      if (window.location.protocol !== 'file:' && window.history?.replaceState) {
        if (window.location.pathname !== '/' || window.location.search || window.location.hash) {
          window.history.replaceState(null, '', '/');
        }
      } else if (window.location.hash) {
        window.location.hash = '';
      }
    } catch {
      // Ignore history/location errors in restricted environments
    }
  }, [defaultPage, navigateToPage]);

  const resolvedPage = profileKey === 'subscriptions_gym' && activePage === 'subscriptions'
    ? 'gym-checkout'
    : activePage;
  const normalizedPage = resolvedPage === 'admin' && isAdminUser(currentUser)
    ? 'settings'
    : resolvedPage;
  const hasCurrentPageAccess = Boolean(currentUser) && canAccessPage(currentUser, normalizedPage, profileKey);

  // When business profile loads asynchronously, keep an untouched default page aligned with the sector.
  useEffect(() => {
    if (prevDefaultPageRef.current !== defaultPage) {
      if (activePage === prevDefaultPageRef.current) {
        setActivePage(defaultPage);
      }
      prevDefaultPageRef.current = defaultPage;
    }
  }, [activePage, defaultPage]);

  // Sync URL/hash navigation changes so direct visits to /admin or #/settings are caught cleanly.
  useEffect(() => {
    function syncFromLocation() {
      const routePage = resolveRoutePageFromLocation(window.location);
      if (routePage) setActivePage(routePage);
    }
    window.addEventListener('hashchange', syncFromLocation);
    window.addEventListener('popstate', syncFromLocation);
    return () => {
      window.removeEventListener('hashchange', syncFromLocation);
      window.removeEventListener('popstate', syncFromLocation);
    };
  }, []);

  // Lets sector-specific themes (styles/sector-gym.css) key off the active business profile.
  useEffect(() => {
    document.documentElement.dataset.sector = profileKey;
    if (profileKey === 'law_firm') releaseBrandForSector();
    return () => { delete document.documentElement.dataset.sector; };
  }, [profileKey]);

  // Learn page-to-page habits and warm the likely next pages so they open instantly.
  const lastPageRef = useRef(null);
  useEffect(() => {
    if (!currentUser || !hasCurrentPageAccess) return;
    recordTransition(lastPageRef.current, normalizedPage);
    lastPageRef.current = normalizedPage;
    prefetchLikelyNext(normalizedPage);
  }, [normalizedPage, currentUser, hasCurrentPageAccess]);

  // A pending gym intent only applies to the page it was meant for.
  useEffect(() => {
    if (activePage !== 'gym-checkout') setGymIntent(null);
    if (activePage !== 'customers') setMemberIntent(null);
  }, [activePage]);

  // Old links (notifications, tutorials, "member file") still say 'subscriptions'; for a gym that is the checkout hub.
  useEffect(() => {
    if (profileKey === 'subscriptions_gym' && activePage === 'subscriptions') setActivePage('gym-checkout');
  }, [profileKey, activePage]);

  // Clicking a Windows notification opens the page it points to.
  useEffect(() => {
    if (!notificationsApi.onNotificationClicked.isAvailable()) return undefined;
    return notificationsApi.onNotificationClicked((notification) => {
      if (notification?.link_page) setActivePage(notification.link_page);
    });
  }, []);

  const checkLicense = useCallback(async () => {
    setLicenseError('');
    try {
      const status = await licenseApi.getLicenseStatus();
      setLicenseStatus(status);
    } catch (error) {
      setLicenseError(error.message || 'تعذر التحقق من وقت الترخيص');
    }
  }, []);

  useEffect(() => {
    checkLicense();
    const unsubscribeStatus = licenseApi.onLicenseStatusChanged.ifAvailable((status) => {
      setLicenseStatus(status);
      setLicenseError('');
    }) || (() => {});
    const unsubscribeError = licenseApi.onLicenseVerificationFailed.ifAvailable((error) => {
      setLicenseError(error?.message || 'تعذر التحقق من وقت الترخيص');
    }) || (() => {});
    return () => {
      unsubscribeStatus();
      unsubscribeError();
    };
  }, [checkLicense]);

  useEffect(() => {
    if (!currentUser || profileKey === 'law_firm' || activePage !== 'pos') return;
    inventoryApi.getCentralServerConfig()
      .then((config) => {
        if (config.baseUrl && !config.warehouseId && canAccessPage(currentUser, 'branches', profileKey)) {
          setActivePage('branches');
        }
      })
      .catch((error) => console.error('تعذر التحقق من إعداد فرع الجهاز:', error));
  }, [activePage, currentUser, profileKey]);

  useEffect(() => {
    if (!currentUser || loadingSession || activePage === 'pos' || showReviewModal) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const status = await inventoryApi.getReviewPromptStatus({ claim: true });
        if (!cancelled && status.shouldPrompt) setShowReviewModal(true);
      } catch (error) {
        console.warn('تعذر التحقق من موعد طلب التقييم:', error);
      }
    }, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activePage, currentUser, loadingSession, showReviewModal]);

  useEffect(() => {
    if (!currentUser) return undefined;
    let cancelled = false;
    async function syncReviewsIfConfigured() {
      try {
        const config = await inventoryApi.getCentralServerConfig();
        if (!cancelled && config.baseUrl) {
          const result = await inventoryApi.syncReviews();
          if (result.error && result.pendingCount > 0) {
            console.warn('تقييمات بانتظار المزامنة:', result.error);
          }
        }
      } catch (error) {
        console.warn('تعذرت مزامنة التقييمات المحفوظة:', error);
      }
    }
    window.addEventListener('online', syncReviewsIfConfigured);
    syncReviewsIfConfigured();
    return () => {
      cancelled = true;
      window.removeEventListener('online', syncReviewsIfConfigured);
    };
  }, [currentUser]);

  async function handleLogout() {
    await logout();
    setActivePage(defaultPage);
  }

  // A law firm's screen holds privileged files: it locks after 15 idle minutes (setting legal_idle_lock_minutes, 0 = off)
  // and opens again with the user's password, without losing what was on screen.
  const [locked, setLocked] = useState(false);
  const idleMinutes = Number(settings?.legal_idle_lock_minutes ?? 15);
  useIdleLogout(Boolean(currentUser) && !locked && profileKey === 'law_firm', idleMinutes, () => setLocked(true));
  useEffect(() => { if (!currentUser) setLocked(false); }, [currentUser]);

  useEffect(() => {
    if (hasCurrentPageAccess && !isBusinessProfilePageEnabled(normalizedPage, profileKey, isModuleEnabled)) {
      setActivePage(defaultPage);
    }
  }, [hasCurrentPageAccess, normalizedPage, defaultPage, isModuleEnabled, profileKey]);

  if (licenseError) {
    return (
      <LicenseLockScreen
        hwid={licenseStatus?.hwid}
        error={licenseError}
        onRetry={checkLicense}
        onActivateSuccess={(newStatus) => {
          setLicenseStatus(newStatus);
          setLicenseError('');
        }}
      />
    );
  }

  if (!licenseStatus) {
    return (
      <ThreeLoadingScreen
        fullscreen
        text="جاري التحقق من الترخيص"
        subtext="يتم التحقق من وقت الخادم قبل فتح النظام..."
      />
    );
  }

  if (licenseStatus.isExpired && !licenseStatus.isActivated) {
    return (
      <LicenseLockScreen
        hwid={licenseStatus.hwid}
        reason={licenseStatus.reason || ''}
        onActivateSuccess={(newStatus) => setLicenseStatus(newStatus)}
      />
    );
  }

  if (loadingSession) {
    return (
      <ThreeLoadingScreen
        fullscreen
        text="أهلاً بك في نظام FOX.CLOUD"
        subtext="نسعد بخدمتك، نجهّز لك مساحة العمل الآن..."
      />
    );
  }

  // الدخول مسموح فقط لو الأدمن موجود فعلاً (محلياً، أو على السيرفر المركزي لأن preload بيرجّع hasAdmin:true هناك).
  // لو الحالة مجهولة أو مفيش أدمن، نفتح الإعداد الأولي بدل شاشة الدخول.
  if (setupRequired || (!currentUser && setupStatus?.hasAdmin !== true)) {
    return <InitialSetupPage />;
  }

  if (!currentUser) {
    return <LoginPage />;
  }

  if (currentUser.forcePasswordChange === true) {
    return (
      <ForcePasswordChangePage
        onSuccess={() => setCurrentUser((prev) => ({ ...prev, forcePasswordChange: false }))}
      />
    );
  }

  function renderPage() {
    const page = normalizedPage;

    // 1. قفل صفحات الأدمن والصفحات غير المصرح بها: عرض شاشة 404 مع سهم الرجوع للصفحة الرئيسية
    if (!hasCurrentPageAccess) {
      return <UnauthorizedPage onGoHome={goHome} />;
    }

    // 2. فحص توافق الصفحة مع قطاع المنشأة
    if (!['profile', 'updates'].includes(page) && !isBusinessProfilePageEnabled(page, profileKey, isModuleEnabled)) {
      if (profileKey === 'crm') return <CRMPage />;
      if (profileKey === 'law_firm') return <TodayPage onNavigate={navigateToPage} currentUser={currentUser} />;
      return <POSPage onNavigate={navigateToPage} />;
    }

    switch (page) {
      case 'today':
        return <TodayPage onNavigate={navigateToPage} currentUser={currentUser} />;
      case 'products':
        return <ProductsPage onNavigate={setActivePage} />;
      case 'menu':
        return <MenuPage onNavigate={navigateToPage} />;
      case 'branches':
        return <InventoryManagementPage key={inventoryTab} initialTab={inventoryTab} />;
      case 'appointments':
        return <AppointmentsPage key={appointmentsTab} initialTab={appointmentsTab} onNavigate={navigateToPage} />;
      case 'pos':
        return <POSPage onNavigate={navigateToPage} />;
      case 'kitchen':
        return <KitchenDisplayPage />;
      case 'reservations':
        return <ReservationsPage />;
      case 'waste':
        return <WastePage />;
      case 'food-cost':
        return <FoodCostPage />;
      case 'delivery-inbox':
        return <DeliveryInboxPage />;
      case 'batches':
        return <BatchesPage />;
      case 'salon':
        return <SalonPage />;
      case 'subscriptions':
        return <SubscriptionsPage />;
      case 'vehicles':
        return <VehiclesPage />;
      case 'work-orders':
        return <WorkOrdersPage />;
      case 'service-reminders':
        return <MaintenanceRemindersPage />;
      case 'workshop-reports':
        return <WorkshopReportsPage onNavigate={navigateToPage} />;
      case 'trainers':
        return <GymTrainingPage />;
      case 'gym-gate':
        return <GymGatePage onNavigate={navigateToPage} />;
      case 'gym-checkout':
        return <GymCheckoutPage key={gymIntent ? `${gymIntent.action}-${gymIntent.customerId}` : 'hub'} intent={gymIntent} />;
      case 'gym-attendance':
        return <GymAttendancePage />;
      case 'commissions':
        return <CommissionsPage />;
      case 'returns':
        return <ReturnsPage />;
      case 'shifts':
        return <ShiftsPage />;
      case 'reports':
        return <ReportsPage onNavigate={setActivePage} />;
      case 'recommendations':
        return <RecommendationsPage sectorKey={profileKey} onNavigate={setActivePage} />;
      case 'customers':
        return <CustomersEntry key={memberIntent ? `m-${memberIntent.customerId}` : 'list'} profileKey={profileKey} memberIntent={memberIntent} onNavigate={setActivePage} onNavigateWithOptions={navigateToPage} />;
      case 'crm':
        return <CRMPage />;
      case 'suppliers':
        return <SuppliersPage onNavigate={navigateToPage} />;
      case 'users':
        return (
          <PageErrorBoundary key={activePage} pageName="users">
            <UsersPage currentUser={currentUser} onNavigate={setActivePage} />
          </PageErrorBoundary>
        );
      case 'attendance':
        return <AttendancePage onNavigate={setActivePage} />;
      case 'leaves':
        return <LeavesPage onNavigate={setActivePage} />;
      case 'settings':
        return <SettingsPage />;
      case 'profile':
        return <ProfilePage onOpenAccountSettings={() => setShowProfileModal(true)} />;
      case 'updates':
        return <UpdatesPage />;
      case 'enterprise':
        return <EnterpriseManagementPage onNavigate={setActivePage} />;
      case 'roles':
        return <RolesPage />;
      case 'salaries':
        return <SalariesPage onNavigate={setActivePage} />;
      case 'webhooks':
        return <WebhooksPage />;
      case 'cases':
        return (
          <CasesPage
            onNavigate={navigateToPage}
            initialCaseId={caseToOpen}
            openCreateOnMount={openNewCaseOnLoad}
            onInitialActionHandled={() => {
              setCaseToOpen(null);
              setOpenNewCaseOnLoad(false);
            }}
          />
        );
      case 'courts':
        return <CourtsPage onNavigate={navigateToPage} />;
      default:
        return <UnauthorizedPage onGoHome={goHome} />;
    }
  }

  return (
    <MobileScannerProvider enabled={Boolean(currentUser)}>
      <PageErrorBoundary key={`${activePage}:${reloadKey}`} pageName={activePage}>
      <div className="app-layout">
        {profileKey === 'law_firm' && currentUser && <LegalQuickSearch onNavigate={navigateToPage} />}
        {profileKey === 'law_firm' && currentUser && <LegalFeedbackHost onNavigate={navigateToPage} />}
        {locked && currentUser && (
          <IdleLockScreen
            username={currentUser.username}
            onUnlock={async (password) => { await authApi.verifyPassword(password, currentUser.username); setLocked(false); }}
            onLogout={async () => { setLocked(false); await handleLogout(); }}
          />
        )}
        <Sidebar
          activePage={activePage}
          onNavigate={setActivePage}
          currentUser={currentUser}
          onLogout={handleLogout}
          onOpenProfile={() => setActivePage('profile')}
          onOpenReview={() => setShowReviewModal(true)}
        />
        <main className="main-content">
          <NavToolbar canBack={history.canBack} canForward={history.canForward} onBack={history.back} onForward={history.forward} onReload={reloadPage} onHome={goHome} />
          <ClockSkewGuard />
          <LicenseBanner
            status={licenseStatus}
            onActivateSuccess={(newStatus, cert) => {
              setLicenseStatus(newStatus);
              if (cert) setActiveCertificate(cert);
            }}
          />
          <div className="main-content-body">
            <Suspense
              fallback={
                <ThreeLoadingScreen
                  size="md"
                  text="أهلاً بك"
                  subtext="لحظات ونكون جاهزين لخدمتك..."
                />
              }
            >
              {renderPage()}
            </Suspense>
          </div>
        </main>

        {showProfileModal && (
          <ProfileModal
            onClose={() => setShowProfileModal(false)}
          />
        )}

        {showReviewModal && (
          <ReviewModal onClose={() => setShowReviewModal(false)} />
        )}

        {activeCertificate && (
          <LicenseCertificateModal
            isOpen={Boolean(activeCertificate)}
            onClose={() => setActiveCertificate(null)}
            initialCertificate={activeCertificate}
          />
        )}

        {currentUser.role === 'admin' && (
          <NotificationToast onNavigate={setActivePage} />
        )}

        {hasCurrentPageAccess && (
          <PageTutorial activePage={normalizedPage} onNavigate={setActivePage} />
        )}
      </div>
    </PageErrorBoundary>
    </MobileScannerProvider>
  );
}

function App() {
  return (
    <UserProvider>
      <SettingsProvider>
        <BusinessProfileProvider>
          <NotificationsProvider>
            <AppContent />
            <RateLimitNotice />
            <ConnectionBadge />
          </NotificationsProvider>
        </BusinessProfileProvider>
      </SettingsProvider>
    </UserProvider>
  );
}

export default App;
