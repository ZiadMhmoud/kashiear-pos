import { useEffect, useMemo, useState } from 'react';
import useProducts from '../hooks/useProducts.js';
import { normalizeErrorMessage } from '../utils/normalizeError.js';
import { useUser } from '../contexts/UserContext.jsx';
import { hasPermission } from '../utils/accessControl.js';
import { formatProductImageUrl } from '../utils/media.js';
import * as productsApi from '../api/products.js';
import * as tablesApi from '../api/tables.js';
import DishDialog from '../components/menu/DishDialog.jsx';
import RecipeDialog from '../components/products/RecipeDialog.jsx';
import { ArchiveDialog, ArchiveGlyph } from '../components/products/ProductDialogs.jsx';
import { PackageIcon, PencilIcon, PlusIcon, SearchIcon } from '../components/icons/PosIcons.jsx';
import '../styles/products.css';
import '../styles/menu.css';

const ALL = '__all__';
const NO_CATEGORY = 'بدون تصنيف';
const LOW_MARGIN = 50;
const money = (value) => (Number(value) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const dishCode = (id) => `P-${String(id).padStart(3, '0')}`;

function PlateGlyph() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="13" r="7" /><circle cx="12" cy="13" r="3.5" />
      <path d="M4 4v5M7 4v5M5.5 4v16M19 4c-1.7 1.5-2.5 3.5-2.5 6h2.5v10" />
    </svg>
  );
}

function CostCell({ item }) {
  return <span className="mnu-num">{item?.cost != null ? <>{money(item.cost)} <small>ج.م</small></> : '—'}</span>;
}

function MarginCell({ item }) {
  if (!item) return <div className="mnu-margin" />;
  if (item.margin == null) return <div className="mnu-margin"><span className="prd-muted">{item.missingPrice ? 'سعر مكوّن ناقص' : 'يتحسب بعد الوصفة'}</span></div>;
  return (
    <div className="mnu-margin">
      <span className="mnu-margin__bar" aria-hidden="true">
        <span className={item.low ? 'is-low' : ''} style={{ width: `${Math.max(0, Math.min(100, item.margin))}%` }} />
      </span>
      <span className={`mnu-num ${item.low ? 'mnu-warn' : 'mnu-ok'}`}>{item.margin}%</span>
    </div>
  );
}

// One size: has a recipe or not. A dish with several sizes can have only some of them done.
function RecipeChip({ done, total }) {
  if (done === total) return <span className="mnu-chip mnu-chip--ok">وصفة ✓</span>;
  if (done === 0) return <span className="mnu-chip mnu-chip--warn">من غير وصفة</span>;
  return <span className="mnu-chip mnu-chip--warn">{done} من {total} بوصفة</span>;
}

export default function MenuPage({ onNavigate }) {
  const { currentUser } = useUser();
  const { products, loading, error, addProduct, addVariant, editProduct, editVariant, removeVariant, removeProduct, refresh } = useProducts();
  const access = useMemo(() => ({
    canCreate: hasPermission(currentUser, 'products.create'),
    canEdit: hasPermission(currentUser, 'products.edit'),
    canDelete: hasPermission(currentUser, 'products.delete'),
  }), [currentUser]);

  const [categories, setCategories] = useState([]);
  const [costs, setCosts] = useState(null); // variantId -> food-cost row (admin only: null when not allowed)
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState(ALL);
  const [view, setView] = useState('all'); // all | norecipe | low
  const [dialog, setDialog] = useState(null); // { type: 'add' | 'edit' | 'archive', id? }
  const [notice, setNotice] = useState('');

  const dishes = useMemo(() => products
    .filter((product) => product.kind === 'menu')
    .map((product) => ({
      id: product.id,
      name: product.name,
      description: product.description || '',
      categoryName: product.categoryName || '',
      imagePath: product.image_path,
      // Every size is its own option with its own price and recipe.
      variants: (product.variants || []).map((variant) => ({
        id: variant.id,
        raw: variant,
        size: variant.size || '',
        label: [variant.size, variant.color].filter(Boolean).join(' · ') || 'عادي',
        price: Number(variant.selling_price) || 0,
        hasRecipe: Boolean(variant.has_recipe),
      })),
    })), [products]);

  // The cost screen is admin-only; a cashier simply sees no cost or margin.
  const costKey = dishes.flatMap((d) => d.variants.map((v) => `${v.id}:${v.hasRecipe ? 1 : 0}:${v.price}`)).join('|');
  useEffect(() => {
    let cancelled = false;
    Promise.resolve(tablesApi.getFoodCostReport())
      .then((report) => { if (!cancelled) setCosts(new Map((report?.items || []).map((item) => [item.variantId, item]))); })
      .catch(() => { if (!cancelled) setCosts(null); });
    return () => { cancelled = true; };
  }, [costKey]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(productsApi.getAllCategories())
      .then((list) => { if (!cancelled) setCategories(list || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [products]);

  const rows = useMemo(() => dishes.map((dish) => {
    const variants = dish.variants.map((variant) => {
      const row = costs?.get(variant.id);
      const margin = row && row.foodCostPct != null && !row.hasMissingPrice ? Math.round(100 - row.foodCostPct) : null;
      return {
        ...variant,
        cost: row && !row.hasMissingPrice ? row.cost : null,
        missingPrice: Boolean(row?.hasMissingPrice),
        margin,
        low: margin != null && margin < LOW_MARGIN,
      };
    });
    const prices = variants.map((v) => v.price);
    const lowest = Math.min(...prices);
    const highest = Math.max(...prices);
    return {
      ...dish,
      variants,
      multi: variants.length > 1,
      group: dish.categoryName || NO_CATEGORY,
      priceText: variants.length ? (lowest === highest ? money(lowest) : `${money(lowest)} - ${money(highest)}`) : '—',
      recipeCount: variants.filter((v) => v.hasRecipe).length,
      noRecipe: variants.some((v) => !v.hasRecipe),
      low: variants.some((v) => v.low),
    };
  }), [dishes, costs]);

  const groupNames = useMemo(() => [...new Set(rows.map((row) => row.group))], [rows]);
  const needle = search.trim().toLowerCase();
  const visible = rows.filter((row) => (category === ALL || row.group === category)
    && (view === 'all' || (view === 'norecipe' ? row.noRecipe : row.low))
    && (!needle || row.name.toLowerCase().includes(needle)));
  const groups = groupNames
    .map((name) => ({ name, items: visible.filter((row) => row.group === name) }))
    .filter((group) => group.items.length);

  const noRecipeCount = rows.filter((row) => row.noRecipe).length;
  const lowCount = rows.filter((row) => row.low).length;
  const margins = rows.flatMap((row) => row.variants.map((v) => v.margin)).filter((m) => m != null);
  const avgMargin = margins.length ? Math.round(margins.reduce((a, b) => a + b, 0) / margins.length) : null;

  const target = dialog?.id ? rows.find((row) => row.id === dialog.id) : null;
  // The recipe opens on top of the dish dialog, so unsaved edits in it stay.
  const [recipe, setRecipe] = useState(null); // { id, variantId }
  const recipeDish = recipe ? rows.find((row) => row.id === recipe.id) : null;
  const recipeVariant = recipeDish?.variants.find((v) => v.id === recipe.variantId) || null;
  const close = () => setDialog(null);

  async function withRefresh(action) {
    try {
      await action();
    } finally {
      await refresh();
    }
  }

  const optionData = (size) => ({ size: size.name, sellingPrice: size.price, purchasePrice: 0, stockQuantity: 0 });

  async function saveDish(form) {
    if (!target) {
      const [first, ...rest] = form.sizes;
      let created = null;
      await withRefresh(async () => {
        created = await addProduct({
          name: form.name,
          categoryName: form.categoryName,
          description: form.description,
          imagePath: form.imagePath,
          ...optionData(first),
          kind: 'menu',
        });
        // The dish exists from here on: a failed extra size must not make a retry create it twice.
        try {
          for (const size of rest) await addVariant(created.productId, optionData(size));
        } catch (err) {
          setNotice(`اتحفظ الطبق «${form.name}» بس حجم منه ما اتضافش: ${normalizeErrorMessage(err, 'خطأ')}. افتحه وضيف الحجم.`);
        }
      });
      close();
      return;
    }
    await withRefresh(async () => {
      // Removals first: a size that already sold can't be deleted, and then nothing else changes.
      for (const id of form.removedIds) await removeVariant(id);
      await editProduct(target.id, {
        name: form.name,
        categoryName: form.categoryName,
        description: form.description,
        ...(form.imagePath ? { imagePath: form.imagePath } : {}),
        reason: form.reason,
      });
      for (const size of form.sizes) {
        const original = size.id ? target.variants.find((v) => v.id === size.id) : null;
        if (!size.id) {
          await addVariant(target.id, optionData(size));
        } else if (size.name !== original.size || size.price !== original.price) {
          await editVariant(size.id, {
            size: size.name,
            color: original.raw.color,
            barcode: original.raw.barcode,
            sellingPrice: size.price,
            purchasePrice: Number(original.raw.purchase_price) || 0,
            reason: form.reason,
          });
        }
      }
    });
    close();
  }

  async function moveToStock() {
    await withRefresh(() => editProduct(target.id, { name: target.name, categoryName: target.categoryName, kind: 'stock' }));
    setNotice(`«${target.name}» اتنقل لصفحة المكونات والمخزون.`);
    close();
  }

  return (
    <div className="prd-page mnu-page">
      <header className="mnu-top">
        <div className="mnu-top__title">
          <h1 className="prd-title mnu-title">المنيو</h1>
          <p className="prd-subtitle">الأطباق اللي بتظهر في الكاشير، بتكلفتها وهامش ربحها</p>
        </div>
        <label className="mnu-search">
          <SearchIcon size={18} />
          <input type="search" aria-label="ابحث باسم الطبق" placeholder="ابحث باسم الطبق" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {access.canCreate && (
          <button type="button" className="prd-btn prd-btn--primary" onClick={() => setDialog({ type: 'add' })}>
            <PlusIcon size={18} /> إضافة طبق
          </button>
        )}
      </header>

      {notice && <p className="prd-note" role="status">{notice}</p>}
      {error && <p className="prd-form-error" role="alert">{error}</p>}

      <div className="mnu-body">
        <nav className="mnu-rail" aria-label="التصنيفات والعرض">
          <div className="mnu-rail__group">
            <span className="mnu-rail__label">التصنيفات</span>
            {[{ key: ALL, label: 'الكل', count: rows.length }, ...groupNames.map((name) => ({ key: name, label: name, count: rows.filter((r) => r.group === name).length }))].map((item) => (
              <button
                key={item.key}
                type="button"
                className={`mnu-rail__item ${category === item.key ? 'is-active' : ''}`}
                aria-current={category === item.key ? 'true' : undefined}
                onClick={() => setCategory(item.key)}
              >
                <span>{item.label}</span>
                <span className="mnu-num">{item.count}</span>
              </button>
            ))}
          </div>

          <div className="mnu-rail__group mnu-rail__group--split">
            <span className="mnu-rail__label">محتاج انتباه</span>
            {[{ key: 'norecipe', label: 'من غير وصفة', count: noRecipeCount }, { key: 'low', label: `هامش أقل من ${LOW_MARGIN}%`, count: lowCount }].map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={view === item.key}
                className={`mnu-rail__item mnu-rail__item--attention ${view === item.key ? 'is-active' : ''}`}
                onClick={() => setView(view === item.key ? 'all' : item.key)}
              >
                <span>{item.label}</span>
                <span className="mnu-num">{item.count}</span>
              </button>
            ))}
          </div>

          <button type="button" className="mnu-rail__link" onClick={() => onNavigate?.('products')}>
            <span>الكميات والموردين في<br /><strong>المكونات والمخزون</strong></span>
          </button>
        </nav>

        <main className="mnu-main">
          <section className="mnu-summary" aria-label="ملخص">
            <div><strong className="mnu-num">{rows.length}</strong><span>طبق في المنيو</span></div>
            <div><strong className="mnu-num mnu-ok">{avgMargin == null ? '—' : `${avgMargin}%`}</strong><span>متوسط هامش الربح</span></div>
            <div><strong className="mnu-num mnu-warn">{noRecipeCount}</strong><span>من غير وصفة، بتتباع من غير خصم مخزون</span></div>
          </section>

          <section className="mnu-table" aria-label="الأطباق">
            <div className="mnu-table__scroll">
              <div className="mnu-row mnu-row--head" role="row">
                <span /><span>الطبق</span><span>سعر البيع</span><span>التكلفة</span><span>هامش الربح</span><span>الوصفة</span><span />
              </div>

              {loading && <p className="mnu-empty">جاري تحميل المنيو...</p>}
              {!loading && groups.map((group) => (
                <div key={group.name}>
                  <div className="mnu-group">
                    <h2>{group.name}</h2>
                    <span className="mnu-num mnu-group__count">{group.items.length}</span>
                  </div>
                  {group.items.map((row) => {
                    const only = row.multi ? null : row.variants[0];
                    return (
                      <div key={row.id} className="mnu-dish">
                        <div className="mnu-row" role="row" data-testid="dish-row">
                          <span className="mnu-thumb" title={dishCode(row.id)}>
                            {row.imagePath ? <img src={formatProductImageUrl(row.imagePath)} alt="" /> : <PlateGlyph />}
                          </span>
                          <div className="mnu-name">
                            <strong>{row.name}</strong>
                            {row.multi ? <span>{row.variants.length} أحجام</span> : row.description && <span>{row.description}</span>}
                          </div>
                          <span className="mnu-price mnu-num">{row.priceText} <small>ج.م</small></span>
                          <CostCell item={only} />
                          <MarginCell item={only} />
                          <span><RecipeChip done={row.recipeCount} total={row.variants.length} /></span>
                          <div className="mnu-actions">
                            {access.canEdit && (
                              <button type="button" className="prd-icon-btn" aria-label={`تعديل ${row.name}`} title="تعديل الطبق" onClick={() => setDialog({ type: 'edit', id: row.id })}>
                                <PencilIcon size={18} />
                              </button>
                            )}
                            {only && (
                              <button type="button" className="prd-icon-btn" aria-label={`وصفة ${row.name}`} title="الوصفة" onClick={() => setRecipe({ id: row.id, variantId: only.id })}>
                                <PackageIcon size={18} />
                              </button>
                            )}
                            {access.canDelete && (
                              <button type="button" className="prd-icon-btn" aria-label={`أرشفة ${row.name}`} title="أرشفة الطبق" onClick={() => setDialog({ type: 'archive', id: row.id })}>
                                <ArchiveGlyph size={18} />
                              </button>
                            )}
                          </div>
                        </div>
                        {row.multi && row.variants.map((variant) => (
                          <div key={variant.id} className="mnu-row mnu-row--size" role="row" data-testid="size-row">
                            <span />
                            <div className="mnu-name"><strong>{variant.label}</strong></div>
                            <span className="mnu-price mnu-num">{money(variant.price)} <small>ج.م</small></span>
                            <CostCell item={variant} />
                            <MarginCell item={variant} />
                            <span><RecipeChip done={variant.hasRecipe ? 1 : 0} total={1} /></span>
                            <div className="mnu-actions">
                              <button type="button" className="prd-icon-btn" aria-label={`وصفة ${row.name} ${variant.label}`} title="الوصفة" onClick={() => setRecipe({ id: row.id, variantId: variant.id })}>
                                <PackageIcon size={18} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              ))}
              {!loading && groups.length === 0 && (
                <p className="mnu-empty">
                  {rows.length === 0 ? 'لسه مفيش أطباق في المنيو. اضغط «إضافة طبق» وابدأ.' : 'مفيش أطباق مطابقة للاختيار ده.'}
                </p>
              )}
            </div>
          </section>
        </main>
      </div>

      {(dialog?.type === 'add' || (dialog?.type === 'edit' && target)) && (
        <DishDialog
          dish={dialog.type === 'edit' ? target : null}
          categories={categories}
          access={access}
          onClose={close}
          onSave={saveDish}
          onArchive={() => setDialog({ type: 'archive', id: target.id })}
          onMoveToStock={moveToStock}
          onOpenRecipe={(variantId) => setRecipe({ id: target.id, variantId })}
        />
      )}

      {recipeVariant && (
        <RecipeDialog
          variant={recipeVariant.raw}
          productName={recipeDish.multi ? `${recipeDish.name} - ${recipeVariant.label}` : recipeDish.name}
          products={products.filter((product) => product.kind === 'stock')}
          canEdit={access.canEdit}
          onClose={() => { setRecipe(null); refresh(); }}
        />
      )}

      {dialog?.type === 'archive' && target && (
        <ArchiveDialog
          product={{ name: target.name }}
          onClose={close}
          onConfirm={async () => {
            await withRefresh(() => removeProduct(target.id));
            close();
          }}
        />
      )}
    </div>
  );
}
