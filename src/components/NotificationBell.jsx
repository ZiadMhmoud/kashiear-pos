import { useState, useRef, useEffect } from 'react';
import * as notificationsApi from '../api/notifications.js';
import { useNotifications } from '../contexts/NotificationsContext.jsx';
import { useUser } from '../contexts/UserContext.jsx';

function getNotificationIcon(type) {
  switch (type) {
    case 'shift_opened':
      return '🟢';
    case 'shift_closed':
      return '🔒';
    case 'shift_shortage':
      return '🔴';
    case 'expense_created':
      return '💸';
    case 'low_stock':
      return '⚠️';
    case 'out_of_stock':
      return '🚫';
    case 'sale_return':
    case 'sale_exchange':
      return '🔄';
    case 'sale_credit':
      return '👤';
    case 'purchase_created':
      return '🚚';
    case 'supplier_payment':
      return '💰';
    case 'workshop_received':
      return '🚘';
    case 'workshop_ready':
      return '✅';
    case 'workshop_approval':
      return '⏳';
    case 'workshop_late':
      return '⏰';
    case 'service_due':
      return '🔧';
    case 'welcome':
      return '👋';
    default:
      return '🔔';
  }
}

function formatRelativeTime(dateString) {
  if (!dateString) return '';
  const now = new Date();
  const value = String(dateString).trim();
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const normalizedValue = value.includes(' ') ? value.replace(' ', 'T') : value;
  const date = new Date(hasTimezone ? normalizedValue : `${normalizedValue}Z`);

  if (Number.isNaN(date.getTime())) return '';

  // SQLite's CURRENT_TIMESTAMP is UTC, but it returns a timezone-less string.
  // Append Z above so it is not interpreted as local time by the browser.
  const diffInSec = Math.max(0, Math.floor((now - date) / 1000));

  if (diffInSec < 60) return 'الآن';
  const diffInMin = Math.floor(diffInSec / 60);
  if (diffInMin < 60) return `منذ ${diffInMin} دقيقة`;
  const diffInHours = Math.floor(diffInMin / 60);
  if (diffInHours < 24) return `منذ ${diffInHours} ساعة`;
  const diffInDays = Math.floor(diffInHours / 24);
  return `منذ ${diffInDays} يوم`;
}

function NotificationBell({ onNavigate }) {
  const { notifications, unreadCount, markAsRead, markAllAsRead, clearAll } = useNotifications();
  const { currentUser } = useUser();
  // Same rule as the main process: the owner, or a role with settings.manage.
  const canClearAll = currentUser?.role === 'admin' && (!currentUser.systemRoleKey
    || ['*', 'settings.manage'].some((p) => currentUser.permissions?.includes(p)));
  const [isOpen, setIsOpen] = useState(false);
  const [filter, setFilter] = useState('all'); // 'all' | 'unread'
  const [testNote, setTestNote] = useState(null);

  async function sendTest() {
    try {
      const result = await notificationsApi.sendTestNotification();
      setTestNote(result.desktop
        ? { ok: true, text: 'اتبعت إشعار تجريبي. لو مظهرش في ويندوز راجع إعدادات الإشعارات وFocus Assist.' }
        : { ok: false, text: `الإشعار وصل للجرس بس. ${result.reason}` });
    } catch (err) {
      setTestNote({ ok: false, text: err.message || 'تعذر إرسال الإشعار التجريبي' });
    }
  }
  const dropdownRef = useRef(null);

  // إغلاق القائمة عند النقر خارجها
  useEffect(() => {
    function handleClickOutside(event) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const filteredList = notifications.filter((n) => {
    if (filter === 'unread') return n.is_read === 0;
    return true;
  });

  const handleItemClick = (n) => {
    if (!n.is_read) {
      markAsRead(n.id);
    }
    if (n.link_page && typeof onNavigate === 'function') {
      onNavigate(n.link_page);
      setIsOpen(false);
    }
  };

  return (
    <div className="notification-bell-container" ref={dropdownRef} style={{ position: 'relative' }}>
      {/* Bell Button */}
      <button
        type="button"
        className={`notification-bell-btn ${unreadCount > 0 ? 'has-unread' : ''}`}
        onClick={() => setIsOpen(!isOpen)}
        title="مركز الإشعارات والتنبيهات"
        style={{
          background: isOpen ? '#334155' : 'rgba(255, 255, 255, 0.08)',
          border: '1px solid rgba(255, 255, 255, 0.15)',
          borderRadius: '10px',
          width: '38px',
          height: '38px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          position: 'relative',
          color: '#F8FAFC',
          transition: 'all 0.2s ease',
        }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>

        {unreadCount > 0 && (
          <span
            style={{
              position: 'absolute',
              top: '-4px',
              right: '-4px',
              background: '#EF4444',
              color: '#FFFFFF',
              fontSize: '10.5px',
              fontWeight: '900',
              padding: '1px 5px',
              borderRadius: '10px',
              minWidth: '18px',
              height: '18px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 0 0 2px #15151A, 0 2px 6px rgba(239, 68, 68, 0.6)',
              animation: 'pulse 2s infinite',
            }}
          >
            {unreadCount > 99 ? '+99' : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown Panel */}
      {isOpen && (
        <div className="np-panel">
          <div className="np-head">
            <div className="np-title">
              <span aria-hidden="true">🔔</span>
              <strong>الإشعارات</strong>
              {unreadCount > 0 && <span className="np-badge">{unreadCount} جديد</span>}
            </div>
            {unreadCount > 0 && (
              <button type="button" className="np-readall" onClick={markAllAsRead}>
                تعليم الكل كمقروء ✓
              </button>
            )}
          </div>

          <div className="np-tabs">
            <button type="button" className={`np-tab ${filter === 'all' ? 'is-active' : ''}`} onClick={() => setFilter('all')}>
              الكل ({notifications.length})
            </button>
            <button type="button" className={`np-tab ${filter === 'unread' ? 'is-active' : ''}`} onClick={() => setFilter('unread')}>
              غير مقروءة ({unreadCount})
            </button>
          </div>

          <div className="np-list">
            {filteredList.length === 0 ? (
              <div className="np-empty">
                <div style={{ fontSize: '32px', marginBottom: '8px' }}>📭</div>
                <strong>لا توجد إشعارات حالياً</strong>
                <div style={{ fontSize: '0.85rem', marginTop: '2px' }}>ستظهر التنبيهات هنا فور حدوث أي عملية</div>
              </div>
            ) : (
              filteredList.map((n) => {
                const isUnread = n.is_read === 0;
                return (
                  <div key={n.id} className={`np-item ${isUnread ? 'is-unread' : ''}`} onClick={() => handleItemClick(n)}>
                    <div className="np-icon">{getNotificationIcon(n.type)}</div>
                    <div className="np-main">
                      <div className="np-row">
                        <span className="np-time">
                          {isUnread && <i className="np-dot" />}
                          {formatRelativeTime(n.created_at)}
                        </span>
                      </div>
                      <strong>{n.title}</strong>
                      <p className="np-msg">{n.message}</p>
                      {n.link_page && <span className="np-go">انقر للانتقال ←</span>}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="np-foot">
            {testNote && (
              <span role="status" style={{ fontSize: '0.85rem', fontWeight: 700, color: testNote.ok ? '#15803D' : '#B3261E', textAlign: 'center' }}>{testNote.text}</span>
            )}
            <div className="np-foot__row">
              <button type="button" onClick={sendTest}>🔔 إرسال إشعار تجريبي</button>
              {canClearAll && notifications.length > 0 && (
                <button type="button" className="np-danger" onClick={clearAll}>🗑️ مسح كل الإشعارات</button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default NotificationBell;
