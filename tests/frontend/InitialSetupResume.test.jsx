import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mockLogin = vi.fn();
const mockUserState = {
  createInitialAdmin: vi.fn(),
  completeInitialSetup: vi.fn(),
  setSetupRequired: vi.fn(),
  login: mockLogin,
  currentUser: null,
  setupStatus: null,
};

vi.mock('../../src/contexts/UserContext.jsx', () => ({
  useUser: () => mockUserState,
}));
vi.mock('../../src/contexts/BusinessProfileContext.jsx', () => ({
  useBusinessProfile: () => ({ refreshConfiguration: vi.fn() }),
}));
vi.mock('../../src/api/settings.js', () => ({}));
vi.mock('../../src/components/onboarding/OnboardingStepper.jsx', () => ({ default: () => <div data-testid="stepper" /> }));
vi.mock('../../src/components/onboarding/SectorCardsStep.jsx', () => ({
  default: ({ storeName }) => <div data-testid="sector-step">اختيار القطاع: {storeName}</div>,
}));
vi.mock('../../src/components/onboarding/CatalogPreviewStep.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/onboarding/ProvisioningStep.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/onboarding/LaunchSuccessStep.jsx', () => ({ default: () => null }));

import InitialSetupPage from '../../src/pages/InitialSetupPage.jsx';

describe('InitialSetupPage power-cut resumption', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserState.currentUser = null;
    mockUserState.setupStatus = null;
  });

  test('when admin exists without sector/data and no session, asks admin to log in and resumes at sector step', async () => {
    mockUserState.setupStatus = {
      setupRequired: true,
      hasAdmin: true,
      hasSector: false,
      hasData: false,
      storeName: 'متجر النور',
    };
    mockLogin.mockResolvedValue({ id: 1, username: 'owner', role: 'admin', permissions: ['*'] });

    render(<InitialSetupPage />);

    expect(screen.getByText(/تم إنشاء حساب المدير مسبقاً/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Launch Business/ })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('اسم مستخدم المدير'), { target: { value: 'owner' } });
    fireEvent.change(screen.getByLabelText('كلمة المرور'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'متابعة لاختيار قطاع النشاط' }));

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith('owner', 'secret123'));
    expect(await screen.findByTestId('sector-step')).toHaveTextContent('متجر النور');
  });

  test('when admin session survived the power cut, jumps directly to sector selection', () => {
    mockUserState.setupStatus = {
      setupRequired: true,
      hasAdmin: true,
      hasSector: false,
      hasData: false,
      storeName: 'ورشة الأمل',
    };
    mockUserState.currentUser = { id: 1, username: 'owner', role: 'admin', permissions: ['*'] };

    render(<InitialSetupPage />);

    expect(screen.getByTestId('sector-step')).toHaveTextContent('ورشة الأمل');
  });
});
