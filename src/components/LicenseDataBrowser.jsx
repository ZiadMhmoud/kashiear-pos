import { useMemo, useState } from 'react';
import { normalizeErrorMessage } from '../utils/normalizeError';
import * as licenseApi from '../api/license.js';
import Icon from './LockIcon.jsx';
import { GROUP_ORDER, TECHNICAL_TABLE, getColumnLabel, getTableInfo, translateValue } from './licenseDataCatalog.js';

const BADGE_COLUMNS = new Set(['action_type', 'status']);
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?/;

function getTableLabel(name) {
  return getTableInfo(name).label;
}

function formatTimestamp(value) {
  // بنعرض الوقت زي ما هو متخزن (من غير تحويل منطقة زمنية).
  const d = new Date(String(value).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(value);
  const day = d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
  const time = d.toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  return `${day} · ${time}`;
}

function formatCellValue(col, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
  value = translateValue(col, value);
  if (col === 'user_id') return `مستخدم رقم ${value}`;
  if (col === 'metadata_json' && (value === '{}' || value === 'null')) return 'لا يوجد';
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string' && TIMESTAMP.test(value)) return formatTimestamp(value);
  return String(value);
}

function LicenseDataBrowser({ initialData, onClose }) {
  const [viewerToken, setViewerToken] = useState(initialData.viewerToken);
  const [tables, setTables] = useState(initialData.tables || []);
  const [activeTable, setActiveTable] = useState(initialData.activeTable || '');
  const [preview, setPreview] = useState(initialData.preview || null);
  const [tableFilter, setTableFilter] = useState('');
  const [rowSearch, setRowSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // العميل يشوف بس الأقسام اللي عليها بيانات فعلاً (حلاق مايشوفش جداول محامي أو سوبر ماركت فاضية).
  const usedTables = useMemo(
    () => tables.filter((t) => t.rowCount > 0 && !TECHNICAL_TABLE.test(t.name)),
    [tables]
  );
  const totalRecords = useMemo(
    () => usedTables.reduce((sum, t) => sum + (Number(t.rowCount) || 0), 0),
    [usedTables]
  );
  const biggest = useMemo(
    () => usedTables.reduce((best, t) => (!best || t.rowCount > best.rowCount ? t : best), null),
    [usedTables]
  );

  const groupedTables = useMemo(() => {
    const query = tableFilter.trim().toLowerCase();
    const buckets = new Map();
    for (const t of usedTables) {
      if (query && !t.name.toLowerCase().includes(query) && !getTableLabel(t.name).toLowerCase().includes(query)) continue;
      const group = getTableInfo(t.name)?.group || 'أخرى';
      if (!buckets.has(group)) buckets.set(group, []);
      buckets.get(group).push(t);
    }
    return GROUP_ORDER
      .filter((label) => buckets.has(label))
      .map((label) => [label, buckets.get(label)]);
  }, [usedTables, tableFilter]);

  async function loadTable(tableName, { search = '', page = 1 } = {}) {
    setErrorMessage('');
    setStatusMessage('');
    setLoading(true);
    try {
      const next = await licenseApi.previewLockedData({
        viewerToken,
        table: tableName,
        search,
        page,
        pageSize: 50,
      });
      if (next?.viewerToken) setViewerToken(next.viewerToken);
      if (Array.isArray(next?.tables)) setTables(next.tables);
      setActiveTable(next?.activeTable || tableName);
      setPreview(next?.preview || null);
      setAppliedSearch(search);
    } catch (err) {
      setErrorMessage(normalizeErrorMessage(err) || 'تعذر تحميل بيانات الجدول');
    } finally {
      setLoading(false);
    }
  }

  function handleSelectTable(tableName) {
    setRowSearch('');
    loadTable(tableName, { search: '', page: 1 });
  }

  function handleSearchSubmit(e) {
    e.preventDefault();
    if (!activeTable) return;
    loadTable(activeTable, { search: rowSearch.trim(), page: 1 });
  }

  async function handleExportSingleTable() {
    if (!activeTable) return;
    setErrorMessage('');
    setStatusMessage('');
    setExporting(true);
    try {
      const result = await licenseApi.exportLockedTable({
        viewerToken,
        table: activeTable,
      });
      if (!result?.canceled) {
        setStatusMessage(`✓ تم تصدير جدول "${getTableLabel(activeTable)}" إلى: ${result.path}`);
      }
    } catch (err) {
      setErrorMessage(normalizeErrorMessage(err) || 'تعذر تصدير الجدول');
    } finally {
      setExporting(false);
    }
  }

  async function handleExportEverything() {
    setErrorMessage('');
    setStatusMessage('');
    setExporting(true);
    try {
      const result = await licenseApi.exportAllData({ viewerToken });
      if (!result?.canceled) {
        setStatusMessage(`✓ تم تصدير كل بيانات المتجر إلى: ${result.path}`);
      }
    } catch (err) {
      setErrorMessage(normalizeErrorMessage(err) || 'تعذر تصدير كل البيانات');
    } finally {
      setExporting(false);
    }
  }

  function handleClose() {
    if (viewerToken && licenseApi.releaseDataPreview?.isAvailable?.()) {
      licenseApi.releaseDataPreview(viewerToken).catch(() => {});
    }
    onClose();
  }

  const pageOffset = preview ? ((preview.page || 1) - 1) * (preview.pageSize || 50) : 0;

  return (
    <div className="ldb-backdrop" role="dialog" aria-modal="true" aria-labelledby="data-browser-title">
      <div className="ldb-card">
        <header className="ldb-header">
          <div>
            <h2 id="data-browser-title">بيانات متجرك</h2>
            <p>كل بياناتك محفوظة على جهازك. اختار أي قسم من القائمة عشان تشوف تفاصيله، أو صدّر نسخة كاملة في أي وقت.</p>
          </div>
          <div className="ldb-header-actions">
            <button
              type="button"
              className="ldb-btn-peach"
              onClick={handleExportEverything}
              disabled={exporting || totalRecords === 0}
            >
              <Icon name="download" />
              {exporting ? 'جاري التصدير...' : 'تصدير كل البيانات (Excel)'}
            </button>
            <button type="button" className="ldb-btn-ghost" onClick={handleClose}>
              العودة لشاشة التفعيل
            </button>
          </div>
        </header>

        <div className="ldb-stats">
          <div className="ldb-stat ldb-stat-hero">
            <span>إجمالي السجلات</span>
            <strong>{totalRecords.toLocaleString('ar-EG')}</strong>
            <small>كل العمليات المحفوظة في البرنامج</small>
          </div>
          <div className="ldb-stat">
            <span>أقسام فيها بيانات</span>
            <strong>{usedTables.length.toLocaleString('ar-EG')}</strong>
            <small>جدول مستخدم فعلاً</small>
          </div>
          <div className="ldb-stat">
            <span>أكبر قسم</span>
            <strong className="ldb-stat-text">{biggest ? getTableLabel(biggest.name) : '—'}</strong>
            <small>{biggest ? `${biggest.rowCount.toLocaleString('ar-EG')} سجل` : 'لا توجد بيانات'}</small>
          </div>
          <div className="ldb-stat">
            <span>حالة البيانات</span>
            <strong className="ldb-stat-text ldb-ok">محفوظة وآمنة</strong>
            <small>على هذا الجهاز فقط</small>
          </div>
        </div>

        <div className="ldb-body">
          <aside className="ldb-sidebar" aria-label="قائمة الجداول">
            <label className="ldb-side-label" htmlFor="ldb-table-filter">ابحث عن قسم</label>
            <input
              id="ldb-table-filter"
              type="search"
              className="form-input"
              placeholder="مثلًا: المنتجات، الحضور..."
              aria-label="تصفية الجداول"
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
            />

            {groupedTables.length === 0 ? (
              <div className="ldb-empty">
                {usedTables.length === 0 ? 'لا توجد بيانات مسجلة على هذا الجهاز' : 'لا توجد أقسام مطابقة'}
              </div>
            ) : (
              groupedTables.map(([label, items]) => (
                <div key={label} className="ldb-group">
                  <div className="ldb-group-title">{label}</div>
                  {items.map((t) => (
                    <button
                      key={t.name}
                      type="button"
                      className={`ldb-item ${activeTable === t.name ? 'active' : ''}`}
                      title={t.name}
                      onClick={() => handleSelectTable(t.name)}
                    >
                      <span className="ldb-item-names">
                        <strong>{getTableLabel(t.name)}</strong>
                        <small>{getTableInfo(t.name).fallback ? 'بيانات مسجلة في البرنامج' : getTableInfo(t.name).hint}</small>
                      </span>
                      <span className="ldb-badge">{t.rowCount}</span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </aside>

          <section className="ldb-main" aria-label="محتوى الجدول">
            {activeTable ? (
              <>
                <div className="ldb-toolbar">
                  <div className="ldb-toolbar-title">
                    <h3>{getTableLabel(activeTable)}</h3>
                    {getTableInfo(activeTable)?.hint && <p className="ldb-hint">{getTableInfo(activeTable).hint}</p>}
                    <small>
                      {preview
                        ? `إجمالي السجلات: ${preview.totalRows} · المطابق: ${preview.filteredRows}`
                        : activeTable}
                    </small>
                  </div>

                  <form onSubmit={handleSearchSubmit} className="ldb-search">
                    <input
                      type="search"
                      className="form-input"
                      placeholder="ابحث داخل الجدول..."
                      aria-label="ابحث داخل الجدول"
                      value={rowSearch}
                      onChange={(e) => setRowSearch(e.target.value)}
                    />
                    <button type="submit" className="ldb-btn-soft" disabled={loading}>
                      بحث
                    </button>
                    {appliedSearch && (
                      <button
                        type="button"
                        className="ldb-btn-soft"
                        onClick={() => {
                          setRowSearch('');
                          loadTable(activeTable, { search: '', page: 1 });
                        }}
                      >
                        مسح
                      </button>
                    )}
                  </form>

                  <button
                    type="button"
                    className="ldb-btn-dark"
                    onClick={handleExportSingleTable}
                    disabled={exporting || !preview || preview.totalRows === 0}
                  >
                    <Icon name="download" />
                    تصدير هذا الجدول
                  </button>
                </div>

                {statusMessage && <div className="ldb-success" role="status">{statusMessage}</div>}
                {errorMessage && (
                  <div className="license-modal-error" role="alert">
                    <span>⚠️</span>
                    <span>{errorMessage}</span>
                  </div>
                )}

                <div className="ldb-grid-wrap">
                  {loading ? (
                    <div className="ldb-empty">⏳ جاري تحميل البيانات...</div>
                  ) : !preview || preview.rows.length === 0 ? (
                    <div className="ldb-empty">لا توجد سجلات لعرضها في هذا الجدول.</div>
                  ) : (
                    <table className="ldb-grid">
                      <thead>
                        <tr>
                          <th scope="col">#</th>
                          {preview.columns.map((col) => (
                            <th key={col} scope="col" title={col}>{getColumnLabel(col)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {preview.rows.map((row, idx) => (
                          <tr key={row.id != null ? `${activeTable}-${row.id}-${idx}` : `${activeTable}-${idx}`}>
                            <td className="ldb-idx">{pageOffset + idx + 1}</td>
                            {preview.columns.map((col) => (
                              <td key={col}>
                                {BADGE_COLUMNS.has(col) && row[col] ? (
                                  <span className="ldb-pill">{translateValue(col, String(row[col]))}</span>
                                ) : (
                                  formatCellValue(col, row[col])
                                )}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                {preview && preview.totalPages > 1 && (
                  <div className="ldb-pagination">
                    <div className="ldb-pagination-nav">
                      <button
                        type="button"
                        className="ldb-btn-soft"
                        disabled={loading || preview.page <= 1}
                        onClick={() => loadTable(activeTable, { search: appliedSearch, page: preview.page - 1 })}
                      >
                        السابق
                      </button>
                      <button
                        type="button"
                        className="ldb-btn-soft"
                        disabled={loading || preview.page >= preview.totalPages}
                        onClick={() => loadTable(activeTable, { search: appliedSearch, page: preview.page + 1 })}
                      >
                        التالي
                      </button>
                    </div>
                    <span>
                      صفحة {preview.page} من {preview.totalPages}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <div className="ldb-empty">لا توجد جداول بيانات متاحة للعرض.</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default LicenseDataBrowser;
