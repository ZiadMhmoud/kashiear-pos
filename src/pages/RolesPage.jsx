import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as enterpriseApi from '../api/enterprise.js';
import { useOptionalBusinessProfile } from '../contexts/BusinessProfileContext.jsx';
import { useSettings } from '../contexts/SettingsContext.jsx';
import { getSectorPermissionMeta } from '../utils/sectorPermissions.js';
import {
  AlertIcon, BarsIcon, CarIcon, CardIcon, CheckIcon, ClipboardCheckIcon, ClockIcon, CurrencyIcon,
  DrawerIcon, GiftIcon, InfoIcon, KeyIcon, MonitorIcon, PackageIcon, PlusIcon, ReceiptIcon,
  RefreshIcon, ScaleIcon, SearchIcon, ShieldIcon, SlidersIcon, StarIcon, StoreIcon, UserIcon,
  WarehouseIcon,
} from '../components/icons/PosIcons.jsx';
import '../styles/roles.css';

const MODULE_ICONS = {
  pos: MonitorIcon, inventory: PackageIcon, sales: ReceiptIcon, customers: UserIcon,
  subscriptions: CardIcon, commissions: CurrencyIcon, reports: BarsIcon, settings: ShieldIcon,
  enterprise: SlidersIcon, team: UserIcon, attendance: ClockIcon, leaves: ClipboardCheckIcon,
  roles: KeyIcon, procurement: WarehouseIcon, shifts: DrawerIcon, appointments: ClockIcon,
  promotions: GiftIcon, channels: StoreIcon, ai: StarIcon, cases: ScaleIcon,
  workshop: CarIcon,
};
const ROLE_ICONS = { admin: ShieldIcon, manager: StoreIcon, cashier: MonitorIcon };

const FILTERS = [
  { key: 'all', label: 'الكل' },
  { key: 'enabled', label: 'المفعلة' },
  { key: 'sensitive', label: 'الحساسة' },
];

// "مدير فرع / تشغيل (Manager)" -> "مدير فرع / تشغيل"
const displayName = (name = '') => name.replace(/\s*\([^)]*\)\s*$/, '');

export function countChanges(saved, draft) {
  const a = new Set(saved);
  const b = new Set(draft);
  return [...a].filter((p) => !b.has(p)).length + [...b].filter((p) => !a.has(p)).length;
}

function normalizeCatalog(catalog) {
  if (!catalog || !Array.isArray(catalog.groups) || !Array.isArray(catalog.allPermissions)) {
    return null;
  }
  return {
    ...catalog,
    permissionSet: new Set(catalog.allPermissions),
    sensitive: new Set(catalog.sensitive || []),
    dangerWarnings: catalog.dangerWarnings || {},
    labels: catalog.labels || {},
    defaultRolePermissions: catalog.defaultRolePermissions || {},
  };
}

function RolesPage({ sectorKey: sectorKeyProp }) {
  const businessProfile = useOptionalBusinessProfile();
  const { settings } = useSettings();
  const activeSectorKey = sectorKeyProp
    || businessProfile?.configuration?.profile?.key
    || settings?.business_type
    || settings?.onboarding_sector
    || 'retail';

  const [serverCatalog, setServerCatalog] = useState(null);
  const sectorMeta = useMemo(
    () => serverCatalog || getSectorPermissionMeta(activeSectorKey),
    [serverCatalog, activeSectorKey],
  );

  const expand = useCallback((permissions = [], meta = sectorMeta) => (
    permissions.includes('*')
      ? [...meta.allPermissions]
      : permissions.filter((permission) => meta.permissionSet.has(permission))
  ), [sectorMeta]);

  const [roles, setRoles] = useState([]);
  const [selectedRoleKey, setSelectedRoleKey] = useState('');
  const selectedRoleKeyRef = useRef('');
  useEffect(() => {
    selectedRoleKeyRef.current = selectedRoleKey;
  }, [selectedRoleKey]);
  const [draft, setDraft] = useState([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [form, setForm] = useState({ roleKey: '', roleName: '', description: '' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [dangerWarning, setDangerWarning] = useState('');
  const [error, setError] = useState('');

  const loadRoles = useCallback(async (preferredKey) => {
    setError('');
    try {
      const canFetchCatalog = typeof enterpriseApi.getPermissionCatalog === 'function'
        && (enterpriseApi.getPermissionCatalog.isAvailable?.() ?? true);
      const [result, rawCatalog] = await Promise.all([
        enterpriseApi.getSystemRoles(),
        canFetchCatalog ? enterpriseApi.getPermissionCatalog().catch(() => null) : Promise.resolve(null),
      ]);
      if (!Array.isArray(result)) throw new Error('استجابة الأدوار غير صالحة');

      const resolvedCatalog = normalizeCatalog(rawCatalog);
      if (resolvedCatalog) setServerCatalog(resolvedCatalog);
      const effectiveMeta = resolvedCatalog || getSectorPermissionMeta(activeSectorKey);

      setRoles(result);
      const targetKey = preferredKey || selectedRoleKeyRef.current;
      const selected = result.find((role) => role.role_key === targetKey) || result[0];
      if (selected) {
        setSelectedRoleKey(selected.role_key);
        setDraft(expand(selected.permissions, effectiveMeta));
      }
    } catch (loadError) {
      setError(loadError.message || 'تعذر تحميل الأدوار والصلاحيات');
    } finally {
      setLoading(false);
    }
  }, [activeSectorKey, expand]);

  useEffect(() => {
    loadRoles();
  }, [loadRoles]);

  const selectedRole = roles.find((role) => role.role_key === selectedRoleKey);
  const isAdminRole = selectedRoleKey === 'admin';
  const saved = useMemo(() => expand(selectedRole?.permissions), [expand, selectedRole]);
  const savedSet = useMemo(() => new Set(saved), [saved]);
  const changes = countChanges(saved, draft);
  const draftSet = useMemo(() => new Set(draft), [draft]);

  function selectRole(roleKey) {
    if (roleKey === selectedRoleKey) return;
    if (changes && !window.confirm('فيه تغييرات مش محفوظة على الدور الحالي. تتجاهلها؟')) return;
    const role = roles.find((item) => item.role_key === roleKey);
    setSelectedRoleKey(roleKey);
    setDraft(expand(role?.permissions));
    setMessage('');
    setDangerWarning('');
  }

  function warnIfDangerous(newlyAdded) {
    const dangerous = newlyAdded.filter((permission) => sectorMeta.sensitive.has(permission));
    if (!dangerous.length) return;
    if (dangerous.length === 1) {
      const perm = dangerous[0];
      const label = sectorMeta.labels[perm] || perm;
      const reason = sectorMeta.dangerWarnings?.[perm] || 'تمنح وصولًا حساسًا في النظام.';
      setDangerWarning(`تحذير: الصلاحية «${label}» خطيرة — ${reason}`);
      return;
    }
    const names = dangerous.map((perm) => sectorMeta.labels[perm] || perm).join('، ');
    setDangerWarning(`تحذير: تم تفعيل صلاحيات خطيرة (${names}) — راجعها جيدًا قبل الحفظ.`);
  }

  function togglePermission(permission) {
    if (isAdminRole) return;
    const isAdding = !draft.includes(permission);
    if (isAdding) {
      warnIfDangerous([permission]);
    } else {
      const remainingAddedDangerous = draft.some(
        (item) => item !== permission && sectorMeta.sensitive.has(item) && !savedSet.has(item),
      );
      if (!remainingAddedDangerous) setDangerWarning('');
    }
    setDraft((current) => (current.includes(permission)
      ? current.filter((item) => item !== permission)
      : [...current, permission]));
  }

  function toggleGroup(permissions) {
    if (isAdminRole) return;
    const allSelected = permissions.every((permission) => draftSet.has(permission));
    if (!allSelected) {
      const newlyAdded = permissions.filter((permission) => !draftSet.has(permission));
      warnIfDangerous(newlyAdded);
    }
    setDraft((current) => (allSelected
      ? current.filter((permission) => !permissions.includes(permission))
      : [...new Set([...current, ...permissions])]));
  }

  function copyFrom(roleKey) {
    const source = roles.find((role) => role.role_key === roleKey);
    if (!source) return;
    const copied = expand(source.permissions);
    warnIfDangerous(copied.filter((permission) => !savedSet.has(permission)));
    setDraft([...copied]);
  }

  async function createRole(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const newKey = form.roleKey.trim().toLowerCase();
      await enterpriseApi.createSystemRole({
        roleKey: newKey,
        roleName: form.roleName.trim(),
        description: form.description.trim(),
      });
      setForm({ roleKey: '', roleName: '', description: '' });
      setShowCreateModal(false);
      await loadRoles(newKey);
      setMessage('تم إنشاء الدور. اختر صلاحياته ثم احفظها.');
    } catch (saveError) {
      setError(saveError.message || 'تعذر إنشاء الدور');
    } finally {
      setSaving(false);
    }
  }

  async function savePermissions() {
    const cleanDraft = draft.filter((permission) => sectorMeta.permissionSet.has(permission));
    const newlyAddedSensitive = cleanDraft.filter(
      (permission) => sectorMeta.sensitive.has(permission) && !savedSet.has(permission),
    );
    if (newlyAddedSensitive.length > 0) {
      const details = newlyAddedSensitive
        .map((permission) => `• ${sectorMeta.labels[permission] || permission}: ${sectorMeta.dangerWarnings?.[permission] || 'صلاحية خطيرة'}`)
        .join('\n');
      if (!window.confirm(`تحذير أمان: أنت على وشك منح صلاحيات خطيرة لهذا الدور:\n\n${details}\n\nهل أنت متأكد من الحفظ؟`)) {
        return;
      }
    }

    setSaving(true);
    setError('');
    setMessage('');
    try {
      await enterpriseApi.setRolePermissions(selectedRoleKey, cleanDraft);
      await loadRoles(selectedRoleKey);
      setDangerWarning('');
      setMessage('تم حفظ الصلاحيات وتطبيقها فورًا على الحسابات المرتبطة بالدور.');
    } catch (saveError) {
      setError(saveError.message || 'تعذر حفظ الصلاحيات');
    } finally {
      setSaving(false);
    }
  }

  function openCreate() {
    if (changes && !window.confirm('فيه تغييرات مش محفوظة على الدور الحالي. تتجاهلها؟')) return;
    setDraft(saved);
    setShowCreateModal(true);
  }

  const q = query.trim().toLowerCase();
  const visibleGroups = sectorMeta.groups
    .map((group) => ({
      ...group,
      visible: group.permissions.filter((permission) => {
        if (filter === 'enabled' && !draftSet.has(permission)) return false;
        if (filter === 'sensitive' && !sectorMeta.sensitive.has(permission)) return false;
        if (!q) return true;
        return permission.toLowerCase().includes(q)
          || (sectorMeta.labels[permission] || '').toLowerCase().includes(q)
          || group.moduleName.toLowerCase().includes(q);
      }),
    }))
    .filter((group) => group.visible.length);

  const totalPermissions = sectorMeta.allPermissions.length || 1;
  const fullModules = sectorMeta.groups.filter((group) => group.permissions.every((p) => draftSet.has(p))).length;
  const sensitiveOn = [...sectorMeta.sensitive].filter((p) => draftSet.has(p)).length;
  const enabledCount = sectorMeta.allPermissions.filter((p) => draftSet.has(p)).length;
  const otherRoles = roles.filter((role) => role.role_key !== selectedRoleKey);
  const defaults = (sectorMeta.defaultRolePermissions[selectedRoleKey] || [])
    .filter((permission) => sectorMeta.permissionSet.has(permission));

  return (
    <section className="roles-page">
      <header className="roles-head">
        <div>
          <nav className="roles-crumbs" aria-label="مسار الصفحة">
            <span>الإعدادات</span><span aria-hidden="true">›</span>
            <span>المستخدمون</span><span aria-hidden="true">›</span>
            <span aria-current="page">الأدوار والصلاحيات</span>
          </nav>
          <h1>الأدوار والصلاحيات</h1>
          <p>كل دور بيحدد الشاشات والعمليات المتاحة للمستخدمين التابعين له. التغييرات تسري فورًا بعد الحفظ.</p>
        </div>
        <div className="roles-head-actions">
          <button type="button" className="roles-btn" onClick={openCreate}>
            <PlusIcon size={18} /> إنشاء دور
          </button>
          <button
            type="button"
            className="roles-btn roles-btn--primary"
            onClick={savePermissions}
            disabled={saving || isAdminRole || !selectedRole || !changes}
          >
            <CheckIcon size={18} /> {saving ? 'جارٍ الحفظ...' : 'حفظ الصلاحيات'}
          </button>
        </div>
      </header>

      {error && <p className="roles-alert is-error" role="alert">{error}</p>}
      {dangerWarning && <p className="roles-alert is-error" role="alert">{dangerWarning}</p>}
      {message && <p className="roles-alert is-success" role="status">{message}</p>}

      {loading ? (
        <p role="status" className="roles-empty">جارٍ تحميل الأدوار...</p>
      ) : !roles.length ? (
        <p className="roles-empty roles-card">لا توجد أدوار متاحة.</p>
      ) : (
        <div className="roles-layout">
          <aside className="roles-card roles-list" aria-label="الأدوار">
            <header className="roles-list-head">
              <h2>الأدوار</h2>
              <span>{roles.length} أدوار</span>
            </header>
            <ul>
              {roles.map((role) => {
                const Icon = ROLE_ICONS[role.role_key] || KeyIcon;
                const isAll = (role.permissions || []).includes('*');
                const granted = expand(role.permissions).length;
                return (
                  <li key={role.role_key}>
                    <button
                      type="button"
                      className="roles-list-item"
                      aria-current={role.role_key === selectedRoleKey ? 'true' : undefined}
                      onClick={() => selectRole(role.role_key)}
                    >
                      <span className="roles-icon"><Icon size={18} /></span>
                      <span className="roles-list-body">
                        <span className="roles-list-name">
                          {displayName(role.role_name)}
                          <span className="roles-badge">{role.is_system ? 'نظامي' : 'مخصص'}</span>
                        </span>
                        <span className="roles-muted">
                          {role.user_count ?? 0} مستخدم · {isAll ? 'كل الصلاحيات' : `${granted} من ${sectorMeta.allPermissions.length} صلاحية`}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="roles-list-footer">
              <button type="button" className="roles-btn roles-btn--dashed" onClick={openCreate}>
                <PlusIcon size={18} /> إنشاء دور جديد
              </button>
            </div>
          </aside>

          {selectedRole && (
            <div className="roles-main">
              <section className="roles-card roles-summary" aria-labelledby="role-title">
                <div className="roles-summary-top">
                  <div>
                    <h2 id="role-title">
                      {displayName(selectedRole.role_name)}
                      <code className="roles-code">{selectedRole.role_key}</code>
                    </h2>
                    {selectedRole.description && <p>{selectedRole.description}</p>}
                  </div>
                  {!isAdminRole && (
                    <div className="roles-summary-actions">
                      <select
                        className="roles-btn roles-select"
                        aria-label="نسخ الصلاحيات من دور آخر"
                        value=""
                        onChange={(event) => copyFrom(event.target.value)}
                      >
                        <option value="" disabled>نسخ من دور آخر</option>
                        {otherRoles.map((role) => (
                          <option key={role.role_key} value={role.role_key}>{displayName(role.role_name)}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="roles-btn"
                        onClick={() => {
                          setDangerWarning('');
                          setDraft([...defaults]);
                        }}
                        title={selectedRole.is_system ? 'صلاحيات الدور الأصلية' : 'دور مخصص: الافتراضي بدون صلاحيات'}
                      >
                        <RefreshIcon size={16} /> إعادة للافتراضي
                      </button>
                    </div>
                  )}
                </div>
                <div className="roles-summary-bottom">
                  <div className="roles-progress">
                    <div className="roles-progress-label">
                      <span>الصلاحيات المفعلة</span>
                      <span><b>{enabledCount}</b> من {sectorMeta.allPermissions.length}</span>
                    </div>
                    <div
                      className="roles-progress-track"
                      role="progressbar"
                      aria-label="الصلاحيات المفعلة"
                      aria-valuemin={0}
                      aria-valuemax={totalPermissions}
                      aria-valuenow={enabledCount}
                    >
                      <span style={{ '--pct': `${(enabledCount / totalPermissions) * 100}%` }} />
                    </div>
                  </div>
                  <div className="roles-summary-chips">
                    <span className="roles-badge roles-badge--lg roles-badge--success">
                      <CheckIcon size={14} /> {fullModules} أقسام مفعلة بالكامل
                    </span>
                    {sensitiveOn > 0 && (
                      <span className="roles-badge roles-badge--lg roles-badge--danger">
                        <AlertIcon size={14} /> {sensitiveOn} صلاحيات خطيرة مفعلة
                      </span>
                    )}
                  </div>
                </div>
                {isAdminRole && (
                  <p className="roles-note">مدير النظام يمتلك جميع الصلاحيات، ولا يمكن تقليص صلاحياته.</p>
                )}
              </section>

              <div className="roles-toolbar">
                <label className="roles-search">
                  <SearchIcon size={18} />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="ابحث باسم الصلاحية أو الكود..."
                    aria-label="بحث في الصلاحيات"
                  />
                </label>
                <div className="roles-segmented" role="group" aria-label="تصفية الصلاحيات">
                  {FILTERS.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={filter === item.key}
                      onClick={() => setFilter(item.key)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {!visibleGroups.length && <p className="roles-card roles-empty">مفيش صلاحيات مطابقة.</p>}

              {visibleGroups.map((group) => {
                const Icon = MODULE_ICONS[group.moduleKey] || ShieldIcon;
                const onCount = group.permissions.filter((p) => draftSet.has(p)).length;
                const allOn = onCount === group.permissions.length;
                return (
                  <section
                    key={group.moduleKey}
                    className={`roles-card roles-group${group.restricted ? ' is-restricted' : ''}`}
                    aria-labelledby={`group-${group.moduleKey}`}
                  >
                    <header className="roles-group-head">
                      <span className="roles-icon"><Icon size={18} /></span>
                      <div className="roles-group-title">
                        <h3 id={`group-${group.moduleKey}`}>{group.moduleName}</h3>
                        <span className="roles-muted">{group.description} · {group.permissions.length} صلاحيات</span>
                      </div>
                      <span className={`roles-badge roles-count${allOn ? ' roles-badge--success' : ''}`} dir="ltr">
                        {onCount} / {group.permissions.length}
                      </span>
                      <label className="roles-all">
                        الكل
                        <input
                          type="checkbox"
                          role="switch"
                          className="roles-switch"
                          checked={allOn}
                          disabled={isAdminRole}
                          onChange={() => toggleGroup(group.permissions)}
                          aria-label={`كل صلاحيات ${group.moduleName}`}
                        />
                      </label>
                    </header>
                    <ul className="roles-perm-grid">
                      {group.visible.map((permission) => {
                        const isDangerous = sectorMeta.sensitive.has(permission);
                        return (
                          <li key={permission}>
                            <label className="roles-perm" title={isDangerous ? (sectorMeta.dangerWarnings?.[permission] || 'صلاحية خطيرة') : undefined}>
                              <input
                                type="checkbox"
                                role="switch"
                                className="roles-switch"
                                checked={draftSet.has(permission)}
                                disabled={isAdminRole}
                                onChange={() => togglePermission(permission)}
                              />
                              <span className="roles-perm-text">
                                <span className="roles-perm-name">{sectorMeta.labels[permission] || permission}</span>
                                <span className="roles-perm-tags">
                                  <code className="roles-code">{permission}</code>
                                  {isDangerous && (
                                    <span className="roles-badge roles-badge--danger">خطيرة</span>
                                  )}
                                </span>
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}

              {changes > 0 && (
                <div className="roles-dirtybar" role="status">
                  <InfoIcon size={18} />
                  <p>
                    عندك <b>{changes} تغييرات</b> لسه مش محفوظة على دور «{displayName(selectedRole.role_name)}»
                  </p>
                  <button
                    type="button"
                    className="roles-btn roles-btn--ghost-inverse"
                    onClick={() => {
                      setDangerWarning('');
                      setDraft(saved);
                    }}
                    disabled={saving}
                  >
                    تراجع
                  </button>
                  <button type="button" className="roles-btn roles-btn--primary" onClick={savePermissions} disabled={saving}>
                    {saving ? 'جارٍ الحفظ...' : 'حفظ الصلاحيات'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showCreateModal && (
        <div
          className="roles-modal-overlay"
          onClick={() => !saving && setShowCreateModal(false)}
          onKeyDown={(event) => event.key === 'Escape' && !saving && setShowCreateModal(false)}
        >
          <form
            className="roles-create-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-role-title"
            onSubmit={createRole}
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="new-role-title">إنشاء دور وظيفي</h2>
            <label>
              المفتاح البرمجي
              <input
                value={form.roleKey}
                onChange={(event) => setForm({ ...form, roleKey: event.target.value })}
                pattern="[a-zA-Z][a-zA-Z0-9_-]{1,31}"
                minLength={2}
                maxLength={32}
                placeholder="مثال: accountant"
                required
                autoFocus
                dir="ltr"
              />
            </label>
            <label>
              اسم الدور
              <input
                value={form.roleName}
                onChange={(event) => setForm({ ...form, roleName: event.target.value })}
                maxLength={80}
                required
              />
            </label>
            <label>
              الوصف
              <textarea
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                maxLength={300}
                rows={3}
              />
            </label>
            <div className="roles-modal-actions">
              <button type="button" className="roles-btn" onClick={() => setShowCreateModal(false)} disabled={saving}>إلغاء</button>
              <button type="submit" className="roles-btn roles-btn--primary" disabled={saving}>
                {saving ? 'جارٍ الإنشاء...' : 'إنشاء الدور'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

export default RolesPage;
