import { useMemo, useState } from 'react';
import { normalizeErrorMessage } from '../utils/normalizeError';
import * as licenseApi from '../api/license.js';

const TABLE_LABELS = {
  sales: 'المبيعات والفواتير',
  sale_items: 'بنود المبيعات',
  returns: 'المرتجعات',
  return_items: 'بنود المرتجعات',
  products: 'المنتجات والأصناف',
  product_variants: 'متغيرات المنتجات',
  categories: 'التصنيفات',
  customers: 'العملاء',
  suppliers: 'الموردين',
  purchases: 'فواتير المشتريات',
  purchase_items: 'بنود المشتريات',
  expenses: 'المصروفات',
  users: 'المستخدمين والموظفين',
  shifts: 'الورديات',
  subscriptions: 'الاشتراكات',
  packages: 'الباقات والخطط',
  appointments: 'المواعيد والحجوزات',
  reservations: 'الحجوزات',
  work_orders: 'أوامر الشغل',
  vehicles: 'المركبات',
  cases: 'القضايا',
  courts: 'المحاكم والجلسات',
  warehouses: 'المخازن',
  inventory_movements: 'حركات المخزون',
  loyalty_transactions: 'نقاط الولاء',
  employees: 'الموظفين',
  attendance: 'الحضور والانصراف',
  payroll_runs: 'الرواتب',
  audit_logs: 'سجل العمليات',
};

function getTableLabel(name) {
  return TABLE_LABELS[name] || name;
}

function formatCellValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function LicenseDataBrowser({ initialData, onClose }) {
  const [viewerToken, setViewerToken] = useState(initialData.viewerToken);
  const [tables, setTables] = useState(initialData.tables || []);
  const [activeTable, setActiveTable] = useState(initialData.activeTable || '');
  const [preview, setPreview] = useState(initialData.preview || null);
  const [tableFilter, setTableFilter] = useState('');
  const [showEmptyTables, setShowEmptyTables] = useState(
    !(initialData.tables || []).some((t) => t.rowCount > 0)
  );
  const [rowSearch, setRowSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const nonEmptyCount = useMemo(
    () => tables.filter((t) => t.rowCount > 0).length,
    [tables]
  );
  const totalRecords = useMemo(
    () => tables.reduce((sum, t) => sum + (Number(t.rowCount) || 0), 0),
    [tables]
  );

  const visibleTables = useMemo(() => {
    const query = tableFilter.trim().toLowerCase();
    return tables.filter((t) => {
      if (!showEmptyTables && t.rowCount === 0) return false;
      if (!query) return true;
      const ar = getTableLabel(t.name).toLowerCase();
      return t.name.toLowerCase().includes(query) || ar.includes(query);
    });
  }, [tables, showEmptyTables, tableFilter]);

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

  return (
    <div className="license-data-browser-backdrop" role="dialog" aria-modal="true" aria-labelledby="data-browser-title">
      <div className="license-data-browser-card">
        <header className="license-data-browser-header">
          <div>
            <h2 id="data-browser-title">📊 استعراض وتصدير بيانات المتجر</h2>
            <p>
              بياناتك محفوظة على جهازك بالكامل. يمكنك تصفحها وتصدير أي جدول أو تصدير قاعدة البيانات كاملة في أي وقت.
            </p>
            <div className="license-data-stats">
              <span>الجداول النشطة: <strong>{nonEmptyCount}</strong></span>
              <span>إجمالي السجلات: <strong>{totalRecords.toLocaleString('ar-EG')}</strong></span>
            </div>
          </div>
          <div className="license-data-header-actions">
            <button
              type="button"
              className="license-btn-submit"
              onClick={handleExportEverything}
              disabled={exporting || totalRecords === 0}
            >
              {exporting ? '⏳ جاري التصدير...' : '📦 تصدير كل البيانات (Excel)'}
            </button>
            <button
              type="button"
              className="license-btn-cancel"
              onClick={handleClose}
            >
              العودة لشاشة التفعيل
            </button>
          </div>
        </header>

        <div className="license-data-browser-body">
          <aside className="license-data-sidebar" aria-label="قائمة الجداول">
            <input
              type="search"
              className="form-input"
              placeholder="تصفية الجداول..."
              aria-label="تصفية الجداول"
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
            />
            <label className="license-data-empty-toggle">
              <input
                type="checkbox"
                checked={showEmptyTables}
                onChange={(e) => setShowEmptyTables(e.target.checked)}
              />
              <span>إظهار الجداول الفارغة</span>
            </label>

            <div className="license-data-table-list">
              {visibleTables.length === 0 ? (
                <div className="license-data-empty-note">لا توجد جداول مطابقة</div>
              ) : (
                visibleTables.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    className={`license-data-table-item ${activeTable === t.name ? 'active' : ''}`}
                    onClick={() => handleSelectTable(t.name)}
                  >
                    <div className="license-data-table-names">
                      <strong>{getTableLabel(t.name)}</strong>
                      <small>{t.name}</small>
                    </div>
                    <span className="license-data-count-badge">{t.rowCount}</span>
                  </button>
                ))
              )}
            </div>
          </aside>

          <section className="license-data-main" aria-label="محتوى الجدول">
            {activeTable ? (
              <>
                <div className="license-data-toolbar">
                  <div>
                    <h3>{getTableLabel(activeTable)}</h3>
                    <small>
                      {preview
                        ? `إجمالي السجلات: ${preview.totalRows} · المطابق: ${preview.filteredRows}`
                        : activeTable}
                    </small>
                  </div>

                  <form onSubmit={handleSearchSubmit} className="license-data-search-form">
                    <input
                      type="search"
                      className="form-input"
                      placeholder="ابحث داخل الجدول..."
                      aria-label="ابحث داخل الجدول"
                      value={rowSearch}
                      onChange={(e) => setRowSearch(e.target.value)}
                    />
                    <button type="submit" className="hwid-copy-action" disabled={loading}>
                      بحث
                    </button>
                    {appliedSearch && (
                      <button
                        type="button"
                        className="hwid-copy-action"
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
                    className="license-banner-activate-btn"
                    onClick={handleExportSingleTable}
                    disabled={exporting || !preview || preview.totalRows === 0}
                  >
                    📥 تصدير هذا الجدول
                  </button>
                </div>

                {statusMessage && (
                  <div className="license-data-success" role="status">{statusMessage}</div>
                )}
                {errorMessage && (
                  <div className="license-modal-error" role="alert">
                    <span>⚠️</span>
                    <span>{errorMessage}</span>
                  </div>
                )}

                <div className="license-data-grid-wrap">
                  {loading ? (
                    <div className="license-data-empty-note">⏳ جاري تحميل البيانات...</div>
                  ) : !preview || preview.rows.length === 0 ? (
                    <div className="license-data-empty-note">لا توجد سجلات لعرضها في هذا الجدول.</div>
                  ) : (
                    <table className="license-data-grid">
                      <thead>
                        <tr>
                          {preview.columns.map((col) => (
                            <th key={col}>{col}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {preview.rows.map((row, idx) => (
                          <tr key={row.id != null ? `${activeTable}-${row.id}-${idx}` : `${activeTable}-${idx}`}>
                            {preview.columns.map((col) => (
                              <td key={col}>{formatCellValue(row[col])}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                {preview && preview.totalPages > 1 && (
                  <div className="license-data-pagination">
                    <button
                      type="button"
                      className="hwid-copy-action"
                      disabled={loading || preview.page <= 1}
                      onClick={() => loadTable(activeTable, { search: appliedSearch, page: preview.page - 1 })}
                    >
                      السابق
                    </button>
                    <span>
                      صفحة {preview.page} من {preview.totalPages}
                    </span>
                    <button
                      type="button"
                      className="hwid-copy-action"
                      disabled={loading || preview.page >= preview.totalPages}
                      onClick={() => loadTable(activeTable, { search: appliedSearch, page: preview.page + 1 })}
                    >
                      التالي
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="license-data-empty-note">لا توجد جداول بيانات متاحة للعرض.</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default LicenseDataBrowser;
