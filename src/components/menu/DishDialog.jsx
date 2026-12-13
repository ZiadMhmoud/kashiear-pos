import { useEffect, useState } from 'react';
import * as productsApi from '../../api/products.js';
import { normalizeErrorMessage } from '../../utils/normalizeError.js';
import { Dialog, ArchiveGlyph } from '../products/ProductDialogs.jsx';
import { PlusIcon, PackageIcon, TrashIcon } from '../icons/PosIcons.jsx';

const blankSize = () => ({ key: `new-${Math.random().toString(36).slice(2)}`, id: null, name: '', price: '' });

/**
 * Add or edit one dish: name, category, short description, picture, and its
 * sizes (each with its own price and recipe; a dish with one size has just one
 * price). No barcode, color or stock: a dish is sold by its recipe, and the
 * quantities live on the ingredients page.
 */
export default function DishDialog({
  dish, categories, access, onClose, onSave, onArchive, onMoveToStock, onOpenRecipe,
}) {
  const editing = Boolean(dish);
  const [form, setForm] = useState({
    name: dish?.name || '',
    categoryName: dish?.categoryName || '',
    description: dish?.description || '',
    imagePath: null, // null = keep the current picture
    reason: '',
  });
  const [sizes, setSizes] = useState(() => (dish
    ? dish.variants.map((v) => ({ key: `v-${v.id}`, id: v.id, name: v.size || '', price: String(v.price), originalPrice: v.price, hasRecipe: v.hasRecipe }))
    : [blankSize()]));
  const [removedIds, setRemovedIds] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = (field, value) => setForm((previous) => ({ ...previous, [field]: value }));
  const updateSize = (key, field, value) => setSizes((rows) => rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)));

  const several = sizes.length > 1;
  const priceChanged = sizes.some((row) => row.id && Number(row.price) !== Number(row.originalPrice));
  const anyRecipe = sizes.some((row) => row.hasRecipe);

  useEffect(() => { setError(''); }, [form.name, sizes]);

  function removeSize(row) {
    setSizes((rows) => rows.filter((r) => r.key !== row.key));
    if (row.id) setRemovedIds((ids) => [...ids, row.id]);
  }

  async function pickImage() {
    try {
      const path = await productsApi.selectProductImage();
      if (path) update('imagePath', path);
    } catch (err) {
      setError(normalizeErrorMessage(err, 'تعذر اختيار الصورة'));
    }
  }

  async function run(action, fallback) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(normalizeErrorMessage(err, fallback));
      setBusy(false);
    }
  }

  const submit = (event) => {
    event.preventDefault();
    const names = sizes.map((row) => row.name.trim().toLowerCase());
    if (several && names.some((name) => !name)) { setError('اكتب اسم لكل حجم (مثال: صغير، وسط، كبير)'); return undefined; }
    if (new Set(names).size !== names.length) { setError('فيه حجمين بنفس الاسم'); return undefined; }
    return run(() => onSave({
      ...form,
      sizes: sizes.map((row) => ({ id: row.id, name: row.name.trim(), price: Number(row.price) })),
      removedIds,
    }), 'تعذر حفظ الطبق');
  };

  return (
    <Dialog
      title={editing ? 'تعديل طبق' : 'إضافة طبق'}
      subtitle="الاسم والأسعار هنا. المكونات في الوصفة، والكميات من صفحة المكونات والمخزون."
      icon={<PlusIcon size={20} />}
      onClose={onClose}
    >
      <form className="prd-dialog__body" onSubmit={submit}>
        <div className="prd-form-grid">
          <label className="prd-field prd-field--wide">
            <span className="prd-field__label">اسم الطبق <span className="prd-req">*</span></span>
            <input className="prd-input" value={form.name} onChange={(e) => update('name', e.target.value)} maxLength={120} required />
          </label>
          <label className="prd-field">
            <span className="prd-field__label">التصنيف</span>
            <input className="prd-input" list="mnu-category-list" value={form.categoryName} onChange={(e) => update('categoryName', e.target.value)} maxLength={60} />
          </label>
          <label className="prd-field">
            <span className="prd-field__label">وصف قصير (اختياري)</span>
            <input className="prd-input" value={form.description} onChange={(e) => update('description', e.target.value)} maxLength={1000} placeholder="مثال: لحم مشوي مع جبنة شيدر" />
          </label>
        </div>
        <datalist id="mnu-category-list">
          {categories.map((category) => <option key={category.id} value={category.name} />)}
        </datalist>

        <fieldset className="mnu-sizes">
          <legend>{several ? 'الأحجام والأسعار' : 'السعر'}</legend>
          {sizes.map((row, index) => (
            <div className="mnu-size-row" key={row.key}>
              {several && (
                <label className="prd-field">
                  <span className="prd-field__label">اسم الحجم</span>
                  <input className="prd-input" value={row.name} onChange={(e) => updateSize(row.key, 'name', e.target.value)} maxLength={60} placeholder="مثال: وسط" aria-label={`اسم الحجم ${index + 1}`} />
                </label>
              )}
              <label className="prd-field">
                <span className="prd-field__label">سعر البيع (ج.م) <span className="prd-req">*</span></span>
                <input
                  className="prd-input prd-input--num"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={row.price}
                  onChange={(e) => updateSize(row.key, 'price', e.target.value)}
                  aria-label={several ? `سعر ${row.name || `الحجم ${index + 1}`}` : 'سعر البيع'}
                  required
                />
              </label>
              <div className="mnu-size-row__actions">
                {editing && row.id && onOpenRecipe && (
                  <button type="button" className="prd-btn prd-btn--ghost" onClick={() => onOpenRecipe(row.id)} aria-label={`وصفة ${row.name || dish.name}`}>
                    <PackageIcon size={16} /> {row.hasRecipe ? 'الوصفة ✓' : 'إضافة وصفة'}
                  </button>
                )}
                {several && (!row.id || access.canDelete) && (
                  <button type="button" className="prd-icon-btn prd-icon-btn--danger" onClick={() => removeSize(row)} aria-label={`حذف الحجم ${row.name || index + 1}`}>
                    <TrashIcon size={16} />
                  </button>
                )}
              </div>
            </div>
          ))}
          {priceChanged && (
            <label className="prd-field">
              <span className="prd-field__label">سبب تغيير السعر <span className="prd-req">*</span></span>
              <input className="prd-input" value={form.reason} onChange={(e) => update('reason', e.target.value)} placeholder="مثال: زيادة سعر الخامات" minLength={3} maxLength={200} required />
            </label>
          )}
          {(!editing || access.canCreate) && (
            <button
              type="button"
              className="prd-btn prd-btn--ghost mnu-size-add"
              onClick={() => setSizes((rows) => [...rows, blankSize()])}
            >
              <PlusIcon size={16} /> إضافة حجم
            </button>
          )}
          {editing && <p className="prd-muted">الحجم اللي اتباع قبل كده بيتعدّل بس، مش بيتحذف.</p>}
        </fieldset>

        <div className="prd-image-pick">
          <button type="button" className="prd-btn prd-btn--ghost" onClick={pickImage}>
            {form.imagePath || dish?.imagePath ? 'تغيير الصورة' : 'إضافة صورة الطبق'}
          </button>
          {form.imagePath && <span className="prd-image-pick__ok">تم إرفاق الصورة</span>}
          <span className="prd-muted">بتظهر على زرار الطبق في الكاشير</span>
        </div>

        {error && <p className="prd-form-error" role="alert">{error}</p>}

        <div className="prd-dialog__actions mnu-dialog-actions">
          {editing && (
            <div className="mnu-dialog-actions__side">
              {access.canDelete && (
                <button type="button" className="prd-btn prd-btn--ghost mnu-danger" onClick={onArchive} disabled={busy}>
                  <ArchiveGlyph size={16} /> أرشفة الطبق
                </button>
              )}
              {access.canEdit && !anyRecipe && (
                <button type="button" className="prd-btn prd-btn--ghost" onClick={() => run(onMoveToStock, 'تعذر النقل')} disabled={busy}>
                  نقل للمكونات
                </button>
              )}
            </div>
          )}
          <button type="button" className="prd-btn prd-btn--ghost" onClick={onClose}>إلغاء</button>
          <button type="submit" className="prd-btn prd-btn--primary" disabled={busy}>
            {busy ? 'جاري الحفظ...' : 'حفظ الطبق'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
