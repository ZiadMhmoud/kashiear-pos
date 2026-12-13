import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import UpdatesPage from '../../src/pages/UpdatesPage.jsx';

const api = vi.hoisted(() => ({
  getAppUpdateStatus: vi.fn(),
  checkForAppUpdate: vi.fn(),
  installAppUpdate: vi.fn(),
  getAppReleaseHistory: vi.fn(),
  onAppUpdateStatus: vi.fn(),
}));

vi.mock('../../src/api/app.js', () => {
  const available = (fn) => Object.assign(fn, { isAvailable: () => true });
  return {
    getAppUpdateStatus: available(api.getAppUpdateStatus),
    checkForAppUpdate: available(api.checkForAppUpdate),
    installAppUpdate: available(api.installAppUpdate),
    getAppReleaseHistory: available(api.getAppReleaseHistory),
    onAppUpdateStatus: available(api.onAppUpdateStatus),
  };
});

describe('Fox update history page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getAppUpdateStatus.mockResolvedValue({
      state: 'up-to-date',
      currentVersion: '1.0.2',
      supported: true,
    });
    api.getAppReleaseHistory.mockResolvedValue([{
      tag: 'v1.0.3',
      version: '1.0.3',
      name: 'إصلاح قاعدة البيانات',
      publishedAt: '2026-12-10T12:00:00.000Z',
      notes: '<script>يظهر كنص فقط</script>',
    }]);
    api.onAppUpdateStatus.mockReturnValue(() => {});
  });

  test('shows the installed version and published release notes as inert text', async () => {
    render(<UpdatesPage />);

    expect(await screen.findByText('1.0.2')).toBeInTheDocument();
    expect(await screen.findByText('<script>يظهر كنص فقط</script>')).toBeInTheDocument();
    expect(screen.getByText('v1.0.3')).toBeInTheDocument();
  });

  test('lets a user who dismissed the prompt restart after the update has downloaded', async () => {
    api.getAppUpdateStatus.mockResolvedValue({
      state: 'downloaded',
      currentVersion: '1.0.2',
      availableVersion: '1.0.3',
      supported: true,
      percent: 100,
    });
    api.installAppUpdate.mockResolvedValue({ success: true });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<UpdatesPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'تثبيت وإعادة التشغيل' }));
    await waitFor(() => expect(api.installAppUpdate).toHaveBeenCalledTimes(1));
    expect(confirmSpy).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});
