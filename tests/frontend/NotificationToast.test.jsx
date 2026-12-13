/**
 * @file NotificationToast.test.jsx
 * @description The corner toast shows the notification, opens its page on click, and stays mounted for its exit
 * animation after the context clears it.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const state = { toastNotification: null, dismissToast: vi.fn(), markAsRead: vi.fn() };
vi.mock('../../src/contexts/NotificationsContext.jsx', () => ({ useNotifications: () => state }));

import NotificationToast from '../../src/components/NotificationToast.jsx';

const toast = { id: 5, type: 'delivery_order', title: 'طلب توصيل جديد', message: 'واتساب #1797 · محمد أحمد', link_page: 'delivery-inbox' };

afterEach(() => { state.toastNotification = null; vi.clearAllMocks(); vi.useRealTimers(); });

describe('NotificationToast', () => {
  test('renders nothing without a notification', () => {
    const { container } = render(<NotificationToast />);
    expect(container.firstChild).toBeNull();
  });

  test('clicking it marks it read, opens its page and dismisses it', () => {
    state.toastNotification = toast;
    const onNavigate = vi.fn();
    render(<NotificationToast onNavigate={onNavigate} />);
    expect(screen.getByText('واتساب #1797 · محمد أحمد')).toBeTruthy();
    fireEvent.click(screen.getByRole('status'));
    expect(state.markAsRead).toHaveBeenCalledWith(5);
    expect(onNavigate).toHaveBeenCalledWith('delivery-inbox');
    expect(state.dismissToast).toHaveBeenCalled();
  });

  test('the close button only dismisses', () => {
    state.toastNotification = toast;
    const onNavigate = vi.fn();
    render(<NotificationToast onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button', { name: 'إغلاق الإشعار' }));
    expect(state.dismissToast).toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('after the context clears it, it plays the exit animation and then unmounts', () => {
    vi.useFakeTimers();
    state.toastNotification = toast;
    const { rerender, container } = render(<NotificationToast />);
    state.toastNotification = null;
    rerender(<NotificationToast />);
    expect(container.querySelector('.nt.is-leaving')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(300); });
    expect(container.firstChild).toBeNull();
  });
});
