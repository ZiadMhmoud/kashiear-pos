import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import ClockSkewGuard from '../../src/components/ClockSkewGuard.jsx';

const getConnectionState = vi.fn();
vi.mock('../../src/api/license.js', () => ({ getConnectionState: (...a) => getConnectionState(...a) }));

const MINUTE = 60_000;

afterEach(() => {
  getConnectionState.mockReset();
  vi.useRealTimers();
});

describe('ClockSkewGuard', () => {
  test('shows the "check your device clock" window when the device is far behind', async () => {
    getConnectionState.mockResolvedValue({ reachable: true, clockSkewMs: -3 * 60 * MINUTE });
    render(<ClockSkewGuard />);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('راجع على ساعة الجهاز')).toBeInTheDocument();
    expect(screen.getByText(/متأخرة حوالي 3 ساعة/)).toBeInTheDocument();
  });

  test('says "ahead" when the device is in the future', async () => {
    getConnectionState.mockResolvedValue({ clockSkewMs: 2 * 24 * 60 * MINUTE });
    render(<ClockSkewGuard />);
    expect(await screen.findByText(/متقدمة حوالي 2 يوم/)).toBeInTheDocument();
  });

  test.each([
    ['a small drift', { clockSkewMs: 14 * MINUTE }],
    ['exactly zero', { clockSkewMs: 0 }],
    ['no verdict yet (null)', { clockSkewMs: null }],
    ['an old build with no skew field', { reachable: true }],
  ])('stays hidden for %s', async (_name, state) => {
    getConnectionState.mockResolvedValue(state);
    render(<ClockSkewGuard />);
    await waitFor(() => expect(getConnectionState).toHaveBeenCalled());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  test('stays hidden when the bridge is missing or throws', async () => {
    getConnectionState.mockRejectedValue(new Error('no bridge'));
    render(<ClockSkewGuard />);
    await waitFor(() => expect(getConnectionState).toHaveBeenCalled());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  test('disappears by itself once the clock is fixed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getConnectionState.mockResolvedValueOnce({ clockSkewMs: -60 * MINUTE }).mockResolvedValue({ clockSkewMs: 1000 });
    render(<ClockSkewGuard />);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(31_000);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });
});
