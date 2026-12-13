import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import eula from '../../shared/eula.json';
import policy from '../../shared/privacyPolicy.json';

const setSetupRequired = vi.fn();
vi.mock('../../src/contexts/UserContext.jsx', () => ({
  useUser: () => ({ createInitialAdmin: vi.fn(), completeInitialSetup: vi.fn(), setSetupRequired }),
}));
vi.mock('../../src/contexts/BusinessProfileContext.jsx', () => ({
  useBusinessProfile: () => ({ refreshConfiguration: vi.fn() }),
}));
vi.mock('../../src/api/settings.js', () => ({}));
vi.mock('../../src/components/onboarding/SectorCardsStep.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/onboarding/CatalogPreviewStep.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/onboarding/ProvisioningStep.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/onboarding/LaunchSuccessStep.jsx', () => ({ default: () => null }));
vi.mock('../../src/components/onboarding/OnboardingStepper.jsx', () => ({ default: () => null }));

import InitialSetupPage from '../../src/pages/InitialSetupPage.jsx';

beforeEach(() => setSetupRequired.mockReset());

describe('InitialSetupPage terms and privacy', () => {
  test('the terms link opens the real agreement text', () => {
    render(<InitialSetupPage />);
    fireEvent.click(screen.getByRole('button', { name: 'شروط الاستخدام' }));

    expect(screen.getByRole('heading', { name: eula.title })).toBeInTheDocument();
    expect(screen.getByText(eula.sections[0].heading)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Launch Business/ })).not.toBeInTheDocument();
  });

  test('the privacy link opens the privacy policy, filled with the business name typed so far', () => {
    render(<InitialSetupPage />);
    fireEvent.change(screen.getByPlaceholderText(/مكتب الأستاذ أحمد/), { target: { value: 'متجر فوكس' } });
    fireEvent.click(screen.getByRole('button', { name: 'سياسة الخصوصية' }));

    expect(screen.getByRole('heading', { name: 'سياسة الخصوصية' })).toBeInTheDocument();
    expect(screen.getByText(policy.sections[0].heading)).toBeInTheDocument();
    expect(document.body.textContent).toContain('متجر فوكس');
    expect(document.body.textContent).not.toContain('{{');
  });

  test('"back" returns to the signup form with what was typed still there', () => {
    render(<InitialSetupPage />);
    fireEvent.change(screen.getByPlaceholderText(/مكتب الأستاذ أحمد/), { target: { value: 'متجر فوكس' } });
    fireEvent.click(screen.getByRole('button', { name: 'شروط الاستخدام' }));
    fireEvent.click(screen.getByRole('button', { name: 'رجوع لإنشاء الحساب' }));

    expect(screen.getByPlaceholderText(/مكتب الأستاذ أحمد/)).toHaveValue('متجر فوكس');
    expect(setSetupRequired).not.toHaveBeenCalled();
  });

  test('the sign-in button on the reading page really goes back to the login screen', () => {
    render(<InitialSetupPage />);
    fireEvent.click(screen.getByRole('button', { name: 'سياسة الخصوصية' }));
    fireEvent.click(screen.getByRole('button', { name: /العودة لتسجيل الدخول/ }));

    expect(setSetupRequired).toHaveBeenCalledWith(false);
  });
});
