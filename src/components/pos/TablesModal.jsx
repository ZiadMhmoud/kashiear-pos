import { useCallback, useEffect, useState } from 'react';
import * as tablesApi from '../../api/tables.js';
import '../../styles/reservations.css';
import '../../styles/floor.css';
import { CloseIcon, PlusIcon, TrashIcon } from '../icons/PosIcons.jsx';

const pad = (n) => String(n).padStart(2, '0');
const todayText = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const clockText = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/**
 * Floor view: every table, free or busy with its running total, plus today's
 * bookings. Picking a table opens (or resumes) its check; a booking can be
 * seated straight onto a table and its check opens in the POS. Owners can add
 * and remove free tables.
 */
export default function TablesModal({ isOpen, onClose, onSelectTable, onOpenReservations, canManage }) {
  const [tables, setTables] = useState([]);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('all');
  const [upcoming, setUpcoming] = useState({}); // table id -> its next booking (starting within two hours)
  const [bookings, setBookings] = useState([]); // today's bookings
  const [seating, setSeating] = useState(null); // booking waiting for the user to pick its table

  const run = useCallback(async (action) => {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (Array.isArray(result)) setTables(result);
      return result;
    } catch (actionError) {
      setError(actionError?.message || 'تعذر تنفيذ العملية');
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const loadBookings = useCallback(() => {
    Promise.resolve(tablesApi.getUpcomingReservations.ifAvailable())
      .then((list) => setUpcoming(Object.fromEntries((Array.isArray(list) ? list : []).reverse().map((r) => [r.table_id, r]))))
      .catch(() => setUpcoming({}));
    Promise.resolve(tablesApi.getReservations(todayText()))
      .then((list) => setBookings(Array.isArray(list) ? list : []))
      .catch(() => setBookings([]));
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setSeating(null);
    run(() => tablesApi.getTables());
    loadBookings();
  }, [isOpen, run, loadBookings]);

  if (!isOpen) return null;

  async function handleAdd(event) {
    event.preventDefault();
    const result = await run(() => tablesApi.addTable(newName));
    if (result) setNewName('');
  }

  // Seats a booking on a table (opens its check), then continues in the POS with that table.
  async function seatAt(booking, table) {
    const out = await run(async () => {
      await tablesApi.seatReservation(booking.id, table.id);
      return tablesApi.getTables();
    });
    if (!out) return;
    setSeating(null);
    loadBookings();
    onSelectTable(table);
  }

  function pickTable(table) {
    if (seating) { if (!table.tab_id) seatAt(seating, table); return; }
    onSelectTable(table);
  }

  const now = clockText();
  const waiting = bookings.filter((r) => r.status === 'booked').sort((a, b) => a.reserved_at.localeCompare(b.reserved_at));
  const seatedCount = bookings.filter((r) => r.status === 'seated').length;
  const guests = bookings.filter((r) => ['booked', 'seated'].includes(r.status)).reduce((sum, r) => sum + r.party_size, 0);
  const tableOf = (id) => tables.find((t) => t.id === id);
  const busyCount = tables.filter((t) => t.tab_id).length;
  const openTotal = tables.reduce((sum, t) => sum + (t.tab_id ? Number(t.tab_total) || 0 : 0), 0);
  const FILTERS = [['all', 'الكل', tables.length], ['free', 'متاحة', tables.length - busyCount], ['busy', 'مشغولة', busyCount]];
  const shown = tables.filter((t) => filter === 'all' || (filter === 'busy') === Boolean(t.tab_id));

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="held-orders-modal pos-tables-modal flr" role="dialog" aria-label="الطاولات" onClick={(e) => e.stopPropagation()}>
        <div className="held-modal-header">
          <div className="held-title-row">
            <h3>الطاولات</h3>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="إغلاق">
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="held-modal-body">
          {error && <p className="pos-tables-error" role="alert">{error}</p>}

          <div className="flr-layout">
            <div className="flr-main">
              {tables.length === 0 ? (
                <div className="held-empty-state">
                  <p>{canManage ? 'مفيش طاولات لسه. أضف أول طاولة من تحت.' : 'مفيش طاولات لسه. اطلب من المدير يضيفها.'}</p>
                </div>
              ) : (
                <>
                  <section className="flr-summary" aria-label="ملخص الصالة">
                    <dl>
                      <div><dt>متاحة</dt><dd className="is-free">{tables.length - busyCount}</dd></div>
                      <div><dt>مشغولة</dt><dd className="is-busy">{busyCount}</dd></div>
                      <div><dt>حجوزات منتظرة</dt><dd>{waiting.length}</dd></div>
                    </dl>
                    <div className="flr-summary__total"><span>إجمالي الحسابات المفتوحة</span><b>{openTotal.toFixed(2)} <small>ج.م</small></b></div>
                  </section>

                  <div className="flr-filters" role="group" aria-label="تصفية الطاولات">
                    {FILTERS.map(([key, label, n]) => (
                      <button key={key} type="button" className="flr-chip" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} ({n})</button>
                    ))}
                  </div>

                  {seating && (
                    <div className="flr-seating" role="status">
                      <span>اختار طاولة متاحة لتسكين <b>{seating.guest_name}</b> ({seating.party_size} أفراد)</span>
                      <button type="button" onClick={() => setSeating(null)}>إلغاء</button>
                    </div>
                  )}

                  <div className="flr-grid">
                    {shown.map((table) => {
                      const isBusy = Boolean(table.tab_id);
                      const next = upcoming[table.id];
                      const picking = Boolean(seating) && !isBusy;
                      return (
                        <div key={table.id} className="flr-wrap">
                          <button
                            type="button"
                            className={`flr-card ${isBusy ? 'is-busy' : 'is-free'}${picking ? ' is-pick' : ''}`}
                            disabled={busy || (Boolean(seating) && isBusy)}
                            aria-label={`${table.name} — ${isBusy ? 'مشغولة' : 'متاحة'}`}
                            onClick={() => pickTable(table)}
                          >
                            <span className="flr-card__top">
                              <span className="flr-badge"><i />{isBusy ? 'مشغولة' : 'متاحة'}</span>
                              {isBusy && <span className="flr-since">{elapsed(table.opened_at)}</span>}
                            </span>
                            <TableArt />
                            <span className="flr-card__body">
                              <b>{table.name}</b>
                              <span>{isBusy ? `${Number(table.tab_total).toFixed(2)} ج.م` : 'جاهزة للزباين'}</span>
                              <small>{picking ? `اضغط لتسكين ${seating.guest_name}` : isBusy ? `${table.item_count || 0} أصناف` : 'اضغط لفتح حساب'}</small>
                            </span>
                            {next && (
                              <span className="flr-booked" title={`${next.guest_name} · ${next.party_size} أفراد`}>
                                محجوزة {next.reserved_at.slice(11)} · {next.guest_name} · {next.party_size} أفراد
                              </span>
                            )}
                          </button>
                          {canManage && !isBusy && !seating && (
                            <button
                              type="button"
                              className="flr-remove"
                              disabled={busy}
                              aria-label={`حذف ${table.name}`}
                              onClick={() => run(() => tablesApi.removeTable(table.id))}
                            >
                              <TrashIcon size={16} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {canManage && (
                <form className="flr-add" onSubmit={handleAdd}>
                  <input
                    value={newName}
                    maxLength={40}
                    placeholder="اسم الطاولة (اختياري)"
                    aria-label="اسم الطاولة"
                    onChange={(e) => setNewName(e.target.value)}
                  />
                  <button type="submit" disabled={busy}>
                    <PlusIcon size={18} />
                    <span>إضافة طاولة</span>
                  </button>
                </form>
              )}
            </div>

            <aside className="flr-bookings" aria-label="حجوزات اليوم">
              <div className="flr-bookings__head">
                <h4>حجوزات اليوم</h4>
                <p>{guests} فرد · {seatedCount} جالسين الآن</p>
              </div>
              {waiting.length === 0 && <p className="flr-bookings__empty">مفيش حجوزات منتظرة النهارده.</p>}
              <ul>
                {waiting.map((r) => {
                  const table = r.table_id ? tableOf(r.table_id) : null;
                  const late = r.reserved_at.slice(11, 16) < now;
                  const blocked = Boolean(table?.tab_id);
                  return (
                    <li key={r.id} className={seating?.id === r.id ? 'is-armed' : ''}>
                      <time>{r.reserved_at.slice(11, 16)}</time>
                      <span>
                        <b>{r.guest_name}</b>
                        <small>{r.party_size} أفراد · {r.table_name || 'بدون طاولة'}{late ? ' · متأخر' : ''}</small>
                      </span>
                      {table ? (
                        <button type="button" disabled={busy || blocked} title={blocked ? 'الطاولة عليها حساب مفتوح' : undefined} onClick={() => seatAt(r, table)}>
                          {blocked ? 'مشغولة' : 'جلسوا'}
                        </button>
                      ) : (
                        <button type="button" disabled={busy} onClick={() => setSeating(seating?.id === r.id ? null : r)}>تسكين</button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {onOpenReservations && (
                <button type="button" className="flr-bookings__all" onClick={onOpenReservations}>
                  فتح صفحة حجز الطاولات
                </button>
              )}
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}

// Round table with four chairs; colours come from the card via currentColor.
function TableArt() {
  return (
    <svg className="flr-art" viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
      <rect x="26" y="2" width="12" height="9" rx="4.5" fill="currentColor" opacity=".45" />
      <rect x="26" y="53" width="12" height="9" rx="4.5" fill="currentColor" opacity=".45" />
      <rect x="2" y="26" width="9" height="12" rx="4.5" fill="currentColor" opacity=".45" />
      <rect x="53" y="26" width="9" height="12" rx="4.5" fill="currentColor" opacity=".45" />
      <circle cx="32" cy="32" r="17" fill="currentColor" opacity=".18" />
      <circle cx="32" cy="32" r="17" fill="none" stroke="currentColor" strokeWidth="2.5" />
    </svg>
  );
}

// opened_at is stored in UTC ("YYYY-MM-DD HH:MM:SS").
function elapsed(openedAt) {
  const t = Date.parse(`${String(openedAt || '').replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return '';
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  return mins < 60 ? `من ${mins} د` : `من ${Math.floor(mins / 60)} س ${mins % 60} د`;
}
