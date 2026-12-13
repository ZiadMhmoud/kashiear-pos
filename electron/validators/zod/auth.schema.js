const { z, positiveIntId } = require('./middleware');

const loginBodySchema = z.object({
  username: z.string({ error: 'اسم المستخدم مطلوب' }).trim().min(1, 'اسم المستخدم وكلمة المرور مطلوبان').max(120),
  password: z.string({ error: 'كلمة المرور مطلوبة' }).min(1, 'اسم المستخدم وكلمة المرور مطلوبان').max(256),
});

const centralUserCreateSchema = z.object({
  username: z.string({ error: 'اسم المستخدم مطلوب' }).trim().min(1, 'اسم المستخدم مطلوب').max(100),
  password: z.string({ error: 'كلمة المرور مطلوبة' }).min(6, 'كلمة المرور يجب أن تكون 6 أحرف على الأقل').max(256),
  role: z.enum(['admin', 'cashier']).optional().default('cashier'),
  branch_id: positiveIntId('معرف الفرع غير صالح').nullable().optional(),
});

const personalProfileBodySchema = z.object({
  firstName: z.string().max(60).nullable().optional(),
  lastName: z.string().max(60).nullable().optional(),
  email: z.string().max(254)
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'البريد الإلكتروني غير صالح')
    .nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
  gender: z.enum(['male', 'female', 'prefer_not_to_say'], { error: 'النوع غير صالح' }).nullable().optional(),
  dateOfBirth: z.string().nullable().optional(),
  country: z.string().max(100).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  address: z.string().max(240).nullable().optional(),
}).passthrough();

module.exports = {
  loginBodySchema,
  centralUserCreateSchema,
  personalProfileBodySchema,
};
