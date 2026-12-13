import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import LicenseBanner from '../../src/components/LicenseBanner.jsx';
import LicenseLockScreen from '../../src/components/LicenseLockScreen.jsx';

describe('30-day trial UI copy', () => {
  test('LicenseBanner shows 30 days for active trial', () => {
    render(
      <LicenseBanner
        status={{ isTrial: true, isExpired: false, remainingDays: 25, warning: false, hwid: 'ABCD1234' }}
        onActivateSuccess={() => {}}
      />
    );

    expect(screen.getByText(/30 يوماً/)).toBeInTheDocument();
    expect(screen.queryByText(/14 يوماً/)).not.toBeInTheDocument();
  });

  test('LicenseLockScreen shows 30 days when trial ends', () => {
    render(<LicenseLockScreen hwid="ABCD1234" onActivateSuccess={() => {}} />);

    expect(screen.getByText('انتهت الفترة التجريبية (30 يوماً)')).toBeInTheDocument();
    expect(screen.queryByText(/14 يوماً/)).not.toBeInTheDocument();
  });
});
