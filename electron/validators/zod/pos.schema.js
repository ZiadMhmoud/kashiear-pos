const { z, positiveIntId, isoDateString, stripFields } = require('./middleware');

const MAX_PRICE = 10_000_000;
const wholeMilli = (n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6;
const MILLI_MSG = 'الكمية لا تزيد عن 3 أرقام بعد العلامة العشرية';

const idParamSchema = z.object({ id: positiveIntId('المعرف غير صالح') });
const saleIdParamSchema = z.object({ saleId: positiveIntId('معرف البيع غير صالح') });
const barcodeParamSchema = z.object({
  barcode: z.string({ error: 'الباركود مطلوب' }).trim().min(1, 'الباركود مطلوب').max(120, 'الباركود طويل جداً'),
});

// Sales
// Prices are always computed on the server from the catalog; strip any client-sent unitPrice.
const saleItemBodySchema = z.object({
  variantId: z.any(),
  quantity: z.coerce.number({ error: 'الكمية غير صحيحة' })
    .refine(wholeMilli, MILLI_MSG)
    .positive('الكمية يجب أن تكون أكبر من الصفر'),
}).passthrough().transform(stripFields('unitPrice'));

const saleCreateBodySchema = z.object({
  items: z.array(saleItemBodySchema, { error: 'يجب تمرير قائمة أصناف السلة' })
    .min(1, 'سلة المشتريات فارغة! أضف صنفاً واحداً على الأقل'),
  discount: z.coerce.number({ error: 'الخصم يجب أن يكون رقماً' })
    .nonnegative('قيمة الخصم لا يمكن أن تكون سالبة')
    .optional(),
  paymentMethod: z.enum(['cash', 'card', 'credit'], {
    error: 'طريقة الدفع غير صالحة (كاش أو بطاقة أو آجل)',
  }),
  orderMode: z.enum(['dine_in', 'takeaway', 'delivery'], {
    error: 'طريقة استلام الطلب غير صالحة',
  }).nullable().optional(),
  customerName: z.string().nullable().optional(),
  customerPhone: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  tableTabId: positiveIntId('رقم حساب الطاولة غير صالح').nullable().optional(),
  idempotencyKey: z.string().nullable().optional(),
}).passthrough().refine((data) => {
  if (data.paymentMethod === 'credit') {
    return Boolean(data.customerName && String(data.customerName).trim() && data.dueDate);
  }
  return true;
}, 'في حالة البيع بالآجل: اسم العميل وتاريخ استحقاق الدين مطلوبان إجبارياً');

// Products
const productCreateBodySchema = z.object({
  name: z.string({ error: 'اسم المنتج مطلوب' }).trim().min(1, 'اسم المنتج لا يمكن أن يكون فارغاً').max(120, 'اسم المنتج طويل جداً'),
  description: z.string().max(1000).nullable().optional(),
  categoryName: z.string().max(60).nullable().optional(),
  imagePath: z.string().max(500).nullable().optional(),
  size: z.string().max(60).nullable().optional(),
  color: z.string().max(60).nullable().optional(),
  sellingPrice: z.coerce.number({ error: 'سعر البيع غير صحيح' })
    .positive('سعر البيع يجب أن يكون أكبر من الصفر')
    .max(MAX_PRICE, 'سعر البيع كبير جداً'),
  purchasePrice: z.coerce.number({ error: 'سعر الشراء غير صحيح' })
    .nonnegative('سعر الشراء لا يمكن أن يكون سالباً')
    .max(MAX_PRICE, 'سعر الشراء كبير جداً')
    .nullable().optional(),
  stockQuantity: z.coerce.number({ error: 'كمية المخزون غير صحيحة' })
    .refine(wholeMilli, MILLI_MSG)
    .nonnegative('المخزون لا يمكن أن يكون سالباً')
    .max(MAX_PRICE, 'الكمية كبيرة جداً')
    .optional(),
  barcode: z.string().max(100).nullable().optional(),
  kind: z.enum(['stock', 'menu']).optional(),
}).passthrough();

// Shifts
const shiftOpenBodySchema = z.object({
  openingCash: z.coerce.number({ error: 'العهدة الابتدائية غير صحيحة' })
    .nonnegative('العهدة الابتدائية لا يمكن أن تكون سالبة'),
  shiftType: z.enum(['morning', 'evening']).optional(),
  posStation: z.string().max(100).optional(),
  notes: z.string().max(500).nullable().optional(),
}).passthrough();

const shiftCloseBodySchema = z.object({
  shiftId: positiveIntId('معرف الوردية غير صالح').nullable().optional(),
  actualCash: z.coerce.number({ error: 'المبلغ الفعلي غير صحيح' })
    .nonnegative('المبلغ الفعلي لا يمكن أن يكون سالباً'),
  notes: z.string().max(500).nullable().optional(),
}).passthrough();

const shiftExpenseBodySchema = z.object({
  shiftId: positiveIntId('معرف الوردية غير صالح').nullable().optional(),
  amount: z.coerce.number({ error: 'مبلغ المصروف غير صحيح' })
    .positive('مبلغ المصروف يجب أن يكون أكبر من الصفر'),
  category: z.string({ error: 'تصنيف المصروف مطلوب' }).trim().min(1, 'تصنيف المصروف مطلوب').max(120),
  notes: z.string().max(500).nullable().optional(),
}).passthrough();

const shiftListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  status: z.enum(['open', 'closed'], { error: 'حالة الوردية غير صالحة' }).optional(),
  userId: positiveIntId('معرف المستخدم غير صالح').optional(),
  startDate: isoDateString('صيغة تاريخ البداية يجب أن تكون YYYY-MM-DD').optional(),
  endDate: isoDateString('صيغة تاريخ النهاية يجب أن تكون YYYY-MM-DD').optional(),
}).passthrough();

// Returns
const returnProcessBodySchema = z.object({
  saleId: positiveIntId('رقم الفاتورة مطلوب'),
  variantId: positiveIntId('معرف الصنف المرتجع مطلوب'),
  quantity: z.coerce.number({ error: 'الكمية المرتجعة غير صحيحة' })
    .refine(wholeMilli, MILLI_MSG)
    .positive('الكمية المرتجعة يجب أن تكون أكبر من الصفر'),
  reason: z.string().max(500).nullable().optional(),
  mode: z.enum(['return', 'exchange']).nullable().optional(),
  exchangeVariantId: positiveIntId('معرف الصنف البديل غير صالح').nullable().optional(),
  exchangePaymentMethod: z.enum(['cash', 'card', 'bank_transfer']).nullable().optional(),
}).passthrough();

// Customers & Suppliers
const customerCreateBodySchema = z.object({
  name: z.string({ error: 'اسم العميل مطلوب' }).trim().min(1, 'اسم العميل لا يمكن أن يكون فارغاً').max(120),
  phone: z.string().max(40).nullable().optional(),
  email: z.string().max(254).nullable().optional(),
  initialDebt: z.coerce.number({ error: 'الرصيد الافتتاحي غير صحيح' }).nonnegative('الرصيد الافتتاحي لا يمكن أن يكون سالباً').nullable().optional(),
  debtNotes: z.string().max(500).nullable().optional(),
  dueDate: z.string().nullable().optional(),
}).passthrough();

const supplierCreateBodySchema = z.object({
  name: z.string({ error: 'اسم المورد مطلوب' }).trim().min(1, 'اسم المورد لا يمكن أن يكون فارغاً').max(120),
  phone: z.string().max(40).nullable().optional(),
  company: z.string().max(120).nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
}).passthrough();

// Purchases
const purchaseItemBodySchema = z.object({
  product_name: z.string({ error: 'اسم الصنف في فاتورة الشراء مطلوب' }).trim().min(1, 'اسم الصنف مطلوب'),
  quantity: z.coerce.number({ error: 'الكمية غير صحيحة' })
    .refine(wholeMilli, MILLI_MSG)
    .positive('الكمية يجب أن تكون أكبر من الصفر'),
  purchase_price: z.coerce.number({ error: 'سعر الشراء غير صحيح' }).nonnegative('سعر الشراء لا يمكن أن يكون سالباً'),
  selling_price: z.coerce.number({ error: 'سعر البيع غير صحيح' }).nonnegative('سعر البيع لا يمكن أن يكون سالباً').nullable().optional(),
}).passthrough();

const purchaseCreateBodySchema = z.object({
  supplierId: positiveIntId('يجب اختيار المورد أو المصنع'),
  invoiceNumber: z.string().max(100).nullable().optional(),
  items: z.array(purchaseItemBodySchema, { error: 'يجب إضافة أصناف في فاتورة الشراء' })
    .min(1, 'فاتورة الشراء يجب أن تحتوي على صنف واحد على الأقل'),
  paidAmount: z.coerce.number().nonnegative().nullable().optional(),
}).passthrough().transform(stripFields('totalAmount'));

const purchasePaymentBodySchema = z.object({
  supplierId: positiveIntId('معرف المورد مطلوب'),
  purchaseId: positiveIntId('معرف الفاتورة غير صالح').nullable().optional(),
  amount: z.coerce.number({ error: 'مبلغ السداد غير صحيح' }).positive('مبلغ السداد يجب أن يكون أكبر من الصفر'),
  paymentMethod: z.enum(['cash', 'bank_transfer', 'cheque']).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
}).passthrough();

const purchaseListQuerySchema = z.object({
  supplierId: positiveIntId('معرف المورد غير صالح').optional(),
  paymentStatus: z.enum(['all', 'paid', 'partial', 'unpaid'], { error: 'حالة السداد غير صالحة' }).optional(),
}).passthrough();

// Subscriptions & Packages
const packageCreateBodySchema = z.object({
  name: z.string({ error: 'اسم الباقة مطلوب' }).trim().min(1, 'اسم الباقة مطلوب').max(120),
  price: z.coerce.number({ error: 'سعر الباقة غير صحيح' }).nonnegative('سعر الباقة لا يمكن أن يكون سالباً'),
  durationDays: z.coerce.number({ error: 'مدة الباقة غير صحيحة' }).int().positive('مدة الباقة يجب أن تكون أكبر من صفر').optional(),
  duration_days: z.coerce.number({ error: 'مدة الباقة غير صحيحة' }).int().positive('مدة الباقة يجب أن تكون أكبر من صفر').optional(),
}).passthrough();

const subscriptionCreateBodySchema = z.object({
  customer_id: positiveIntId('يرجى اختيار العميل والباقة'),
  package_id: positiveIntId('يرجى اختيار العميل والباقة'),
  auto_renew: z.boolean().optional(),
  notes: z.string().max(500).nullable().optional(),
}).passthrough();

const subscriptionFreezeBodySchema = z.object({
  subscriptionId: positiveIntId('معرف الاشتراك مطلوب'),
  reason: z.string().max(300).nullable().optional(),
}).passthrough();

// Commissions
const commissionRuleCreateBodySchema = z.object({
  title: z.string({ error: 'عنوان القاعدة مطلوب' }).trim().min(1, 'عنوان القاعدة مطلوب').max(120),
  target_type: z.string({ error: 'نوع الهدف مطلوب' }).trim().min(1, 'نوع الهدف مطلوب'),
  calculation_type: z.string({ error: 'طريقة الحساب مطلوبة' }).trim().min(1, 'طريقة الحساب مطلوبة'),
  rate_value: z.coerce.number({ error: 'قيمة النسبة أو المبلغ غير صحيحة' })
    .positive('قيمة النسبة أو المبلغ الثابت يجب أن تكون أكبر من الصفر'),
}).passthrough();

const commissionPayoutBodySchema = z.object({
  userId: positiveIntId('معرف الموظف مطلوب'),
  amount: z.coerce.number({ error: 'مبلغ الصرف غير صحيح' }).positive('مبلغ الصرف يجب أن يكون أكبر من الصفر'),
  paymentMethod: z.string().max(40).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
}).passthrough();

// Courts
const courtCreateBodySchema = z.object({
  name: z.string({ error: 'اسم المحكمة مطلوب' }).trim().min(2, 'اسم المحكمة يجب أن يتكون من حرفين على الأقل').max(180),
  court_type: z.string({ error: 'نوع المحكمة مطلوب' }).trim().min(1, 'نوع المحكمة مطلوب').max(40),
}).passthrough();

const courtUpdateBodySchema = z.object({
  name: z.string().trim().min(1, 'اسم المحكمة لا يمكن أن يكون فارغاً').max(150).optional(),
}).passthrough();

// Onboarding
const onboardingPresetParamSchema = z.object({
  sectorKey: z.string({ error: 'مفتاح القطاع مطلوب' }).trim().min(1).max(64).regex(/^[a-z0-9_-]+$/i, 'مفتاح القطاع غير صالح'),
});

// System & Reports
const REPORT_PRESETS = ['today', 'yesterday', 'week', 'month', 'last_month'];
const reportsQuerySchema = z.object({
  period: z.enum(REPORT_PRESETS, { error: 'الفترة الزمنية للتقرير غير صالحة' }).optional().default('today'),
}).passthrough();

const notificationsQuerySchema = z.object({
  limit: z.coerce.number({ error: 'حد الإشعارات غير صحيح' }).int().min(1).max(100).optional().default(20),
}).passthrough();

module.exports = {
  idParamSchema,
  saleIdParamSchema,
  barcodeParamSchema,
  saleCreateBodySchema,
  productCreateBodySchema,
  shiftOpenBodySchema,
  shiftCloseBodySchema,
  shiftExpenseBodySchema,
  shiftListQuerySchema,
  returnProcessBodySchema,
  customerCreateBodySchema,
  supplierCreateBodySchema,
  purchaseCreateBodySchema,
  purchasePaymentBodySchema,
  purchaseListQuerySchema,
  packageCreateBodySchema,
  subscriptionCreateBodySchema,
  subscriptionFreezeBodySchema,
  commissionRuleCreateBodySchema,
  commissionPayoutBodySchema,
  courtCreateBodySchema,
  courtUpdateBodySchema,
  onboardingPresetParamSchema,
  reportsQuerySchema,
  notificationsQuerySchema,
};
