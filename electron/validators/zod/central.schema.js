const { z, positiveIntId, stripFields } = require('./middleware');

const centralBranchCreateSchema = z.object({
  name: z.string({ error: 'اسم الفرع مطلوب' }).trim().min(1, 'اسم الفرع مطلوب').max(120),
  address: z.string().max(300).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  is_active: z.boolean().optional(),
}).passthrough();

const centralSyncDeviceCreateSchema = z.object({
  branch_id: positiveIntId('اختر فرعًا صالحًا للجهاز'),
  name: z.string({ error: 'اسم الجهاز مطلوب (100 حرف كحد أقصى)' })
    .trim()
    .min(1, 'اسم الجهاز مطلوب (100 حرف كحد أقصى)')
    .max(100, 'اسم الجهاز مطلوب (100 حرف كحد أقصى)'),
});

const centralSyncDeviceSubscriptionSchema = z.object({
  id: positiveIntId('المعرف غير صالح'),
  // ISO date the subscription ends, or null for no end date.
  expires_at: z.string().datetime({ offset: true, error: 'تاريخ انتهاء الاشتراك غير صالح' }).nullable(),
});

const centralIdBodySchema = z.object({
  id: positiveIntId('المعرف غير صالح'),
});

const centralSettingsBodySchema = z.record(
  z.string().min(1),
  z.unknown(),
  { error: 'بيانات الإعدادات غير صالحة' }
).refine((obj) => Object.keys(obj).length > 0, 'بيانات الإعدادات غير صالحة');

const centralWebhookCreateSchema = z.object({
  name: z.string({ error: 'اسم الويب هوك مطلوب' }).trim().min(1, 'اسم الويب هوك مطلوب').max(100),
  url: z.string({ error: 'رابط الويب هوك غير صالح' }).trim().url('رابط الويب هوك غير صالح'),
  events: z.array(z.string()).min(1, 'اختر حدثًا واحدًا على الأقل'),
  is_active: z.boolean().optional(),
}).passthrough();

const centralWebhookUpdateSchema = centralWebhookCreateSchema.extend({
  id: positiveIntId('معرف الويب هوك غير صالح'),
});

const centralKitchenStatusSchema = z.object({
  saleId: positiveIntId('رقم الطلب غير صالح').nullable().optional(),
  roundId: positiveIntId('رقم الطلب غير صالح').nullable().optional(),
  status: z.enum(['new', 'preparing', 'ready', 'served'], { error: 'حالة المطبخ غير صالحة' }),
}).refine((data) => data.saleId != null || data.roundId != null, 'رقم الطلب مطلوب');

const centralSaleItemSchema = z.object({
  variantId: z.union([positiveIntId('معرف الصنف غير صالح'), z.string().min(1)]).optional(),
  productId: positiveIntId('معرف المنتج غير صالح').optional(),
  quantity: z.coerce.number({ error: 'الكمية غير صحيحة' }).positive('الكمية يجب أن تكون أكبر من الصفر'),
}).passthrough().transform(stripFields('unitPrice'));

const centralSaleCreateSchema = z.object({
  items: z.array(centralSaleItemSchema, { error: 'يجب تمرير قائمة أصناف السلة' })
    .min(1, 'سلة المشتريات فارغة! أضف صنفاً واحداً على الأقل'),
  discount: z.coerce.number({ error: 'الخصم يجب أن يكون رقماً' }).nonnegative().optional(),
  paymentMethod: z.enum(['cash', 'card', 'credit'], { error: 'طريقة الدفع غير صالحة' }).optional(),
}).passthrough().transform(stripFields('totalAmount', 'total_amount'));

module.exports = {
  centralBranchCreateSchema,
  centralSyncDeviceCreateSchema,
  centralSyncDeviceSubscriptionSchema,
  centralIdBodySchema,
  centralSettingsBodySchema,
  centralWebhookCreateSchema,
  centralWebhookUpdateSchema,
  centralKitchenStatusSchema,
  centralSaleCreateSchema,
};
