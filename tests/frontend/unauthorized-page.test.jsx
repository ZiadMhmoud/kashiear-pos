import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import UnauthorizedPage from '../../src/components/system/UnauthorizedPage.jsx';
import App from '../../src/App.jsx';

let mockedUser = null;
const mockLogout = vi.fn();
const mockHandleSecurityBreach = vi.fn();

vi.mock('../../src/contexts/UserContext.jsx', () => ({
  UserProvider: ({ children }) => <>{children}</>,
  useUser: () => ({
    currentUser: mockedUser,
    setCurrentUser: vi.fn(),
    logout: mockLogout,
    setupRequired: false,
    loadingSession: false,
    handleSecurityBreach: mockHandleSecurityBreach,
  }),
}));

vi.mock('../../src/contexts/SettingsContext.jsx', () => ({
  SettingsProvider: ({ children }) => <>{children}</>,
  useSettings: () => ({ settings: { business_type: 'retail', store_name: 'متجر تجريبي' } }),
}));

vi.mock('../../src/contexts/BusinessProfileContext.jsx', () => ({
  BusinessProfileProvider: ({ children }) => <>{children}</>,
  useBusinessProfile: () => ({
    configuration: { profile: { key: 'retail' } },
    isModuleEnabled: () => true,
    getTerm: (_key, fallback) => fallback,
  }),
}));

vi.mock('../../src/contexts/NotificationsContext.jsx', () => ({
  NotificationsProvider: ({ children }) => <>{children}</>,
  useNotifications: () => ({ unreadCount: 0, notifications: [], refresh: vi.fn() }),
}));

vi.mock('../../src/contexts/MobileScannerContext.jsx', () => ({
  MobileScannerProvider: ({ children }) => <>{children}</>,
}));

vi.mock('../../src/hooks/useRealtimeSync.js', () => ({ default: () => {} }));
vi.mock('../../src/hooks/useIdleLogout.js', () => ({ default: () => {} }));

vi.mock('../../src/api/license.js', () => ({
  getLicenseStatus: vi.fn(() => Promise.resolve({ isExpired: false, isActivated: true, hwid: 'HWID-1' })),
  onLicenseStatusChanged: { ifAvailable: () => () => {} },
  onLicenseVerificationFailed: { ifAvailable: () => () => {} },
}));

vi.mock('../../src/api/inventory.js', () => ({
  getCentralServerConfig: vi.fn(() => Promise.resolve({ baseUrl: '' })),
  getReviewPromptStatus: vi.fn(() => Promise.resolve({ shouldPrompt: false })),
  syncReviews: vi.fn(() => Promise.resolve({ pendingCount: 0 })),
}));

vi.mock('../../src/api/notifications.js', () => ({
  onNotificationClicked: { isAvailable: () => false },
}));

vi.mock('../../src/components/Sidebar.jsx', () => ({
  default: ({ onNavigate }) => (
    <aside aria-label="sidebar">
      <button type="button" onClick={() => onNavigate('settings')}>link-settings</button>
    </aside>
  ),
}));

vi.mock('../../src/components/ClockSkewGuard.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/LicenseBanner.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/RateLimitNotice.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/ConnectionBadge.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/PageTutorial.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/ThreeLoadingScreen.jsx', () => ({ default: ({ text }) => <div>{text}</div> }));
vi.mock('../../src/pages/POSPage.jsx', () => ({ default: () => <div>POS_HOME_PAGE</div> }));
vi.mock('../../src/pages/SettingsPage.jsx', () => ({ default: () => <div>ADMIN_SETTINGS_PAGE</div> }));

beforeEach(() => {
  mockedUser = { id: 2, username: 'cashier1', role: 'cashier', systemRoleKey: 'cashier', permissions: ['pos.view', 'pos.sell'] };
  mockLogout.mockReset();
  mockHandleSecurityBreach.mockReset();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
});

test('UnauthorizedPage renders 404, exact Arabic message, and a back arrow button', () => {
  const onGoHome = vi.fn();
  const { container } = render(<UnauthorizedPage onGoHome={onGoHome} />);

  expect(screen.getByText('404')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'هذه الصفحه غير مصرح الوصول لك عليها' })).toBeInTheDocument();

  const backButton = screen.getByRole('button', { name: /الرجوع إلى الصفحة الرئيسية/ });
  expect(backButton).toBeInTheDocument();
  expect(container.querySelector('.unauth-back-arrow')).toBeInTheDocument();

  fireEvent.click(backButton);
  expect(onGoHome).toHaveBeenCalledTimes(1);
});

test('non-admin visiting /admin or /settings sees 404 unauthorized screen and can return home with the arrow button', async () => {
  window.history.replaceState(null, '', '/settings');
  render(<App />);

  expect(await screen.findByText('404')).toBeInTheDocument();
  expect(screen.getByText('هذه الصفحه غير مصرح الوصول لك عليها')).toBeInTheDocument();
  expect(screen.queryByText('ADMIN_SETTINGS_PAGE')).not.toBeInTheDocument();
  expect(mockHandleSecurityBreach).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: /الرجوع إلى الصفحة الرئيسية/ }));

  await waitFor(() => {
    expect(screen.getByText('POS_HOME_PAGE')).toBeInTheDocument();
  });
  expect(window.location.pathname).toBe('/');
});

test('non-admin navigating internally to a locked admin page sees 404 unauthorized screen', async () => {
  render(<App />);

  expect(await screen.findByText('POS_HOME_PAGE')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'link-settings' }));

  expect(await screen.findByText('404')).toBeInTheDocument();
  expect(screen.getByText('هذه الصفحه غير مصرح الوصول لك عليها')).toBeInTheDocument();
  expect(screen.queryByText('ADMIN_SETTINGS_PAGE')).not.toBeInTheDocument();
});

test('admin user visiting /admin or /settings can open admin settings', async () => {
  mockedUser = { id: 1, username: 'admin', role: 'admin', systemRoleKey: null, permissions: ['*'] };
  window.history.replaceState(null, '', '/admin');
  render(<App />);

  expect(await screen.findByText('ADMIN_SETTINGS_PAGE')).toBeInTheDocument();
  expect(screen.queryByText('هذه الصفحه غير مصرح الوصول لك عليها')).not.toBeInTheDocument();
});
