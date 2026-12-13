/**
 * Onboarding Sector Presets Data
 * قوالب البداية الجاهزة لمعالج التهيئة الأولى
 * تتضمن:
 * 1. مواعيد العمل الافتراضية
 * 2. الأقسام ومحطات التحضير المرتبطة
 * 3. الإضافات والخيارات بأسعار محلية
 * 4. (لا منتجات ولا أسعار: المالك يضيف منتجاته بنفسه)
 */

const RAW_SECTOR_PRESETS = [
  {
    sector_key: 'retail',
    sector_name: 'تجزئة وملابس (Retail & Apparel)',
    sector_tagline: 'محلات الملابس، الأحذية، الإكسسوارات والموضة',
    icon: 'shirt',
    primary_action_title: 'استقبل أول طلب مبيعات',
    primary_action_route: 'pos',
    terminology: {
      order: 'فاتورة بيع',
      customer: 'زبون / عميل',
      product: 'صنف / موديل',
      unit: 'قطعة',
    },
    enabled_modules: ['pos', 'inventory', 'commissions', 'crm', 'purchases', 'reports', 'settings', 'returns', 'shifts', 'users'],
    default_units: ['قطعة', 'دستة', 'طقم'],
    starter_working_hours: {
      days: ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'],
      open_time: '11:00',
      close_time: '23:30',
      closed_days: ['الجمعة صباحاً'],
      formatted_text: 'السبت - الخميس: 11:00 ص - 11:30 م | الجمعة: بعد صلاة الظهر',
    },
    starter_categories: [
      { name: 'رجالي', station: 'قسم الملابس الرجالية' },
      { name: 'حريمي', station: 'قسم الملابس الحريمية' },
      { name: 'أطفال', station: 'قسم ملابس الأطفال' },
      { name: 'أحذية وإكسسوارات', station: 'قسم الإكسسوار والأحذية' },
    ],
  },
  {
    sector_key: 'grocery',
    sector_name: 'سوبر ماركت وبقالة (Grocery & Market)',
    sector_tagline: 'مواد غذائية، ألبان، منظفات ومبيعات سريعة مع ميزان باركود',
    icon: 'shopping-cart',
    primary_action_title: 'افتح شاشة الكاشير السريع',
    primary_action_route: 'pos',
    terminology: {
      order: 'فاتورة كاشير',
      customer: 'زبون المتجر',
      product: 'سلعة / منتج',
      unit: 'قطعة / كجم',
    },
    enabled_modules: ['pos', 'inventory', 'purchases', 'reports', 'settings', 'returns', 'shifts', 'users'],
    default_units: ['قطعة', 'كيلوجرام', 'كرتونة', 'عبوة'],
    starter_working_hours: {
      days: ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'],
      open_time: '08:00',
      close_time: '01:00',
      closed_days: [],
      formatted_text: 'طوال أيام الأسبوع: 08:00 ص - 01:00 ص (خدمة متواصلة)',
    },
    starter_categories: [
      { name: 'ألبان وأجبان', station: 'ثلاجة الألبان' },
      { name: 'مشروبات ومياه', station: 'ثلاجة المشروبات' },
      { name: 'معلبات وبقوليات', station: 'الأرفف الجافة' },
      { name: 'منظفات ومنزليات', station: 'قسم المنظفات' },
      { name: 'سناكس وحلويات', station: 'كاشير السناكس' },
    ],
  },
  {
    sector_key: 'cafe_restaurant',
    sector_name: 'مطاعم وكافيهات (Cafe & Food)',
    sector_tagline: 'مشروبات، وجبات سريعة، طاولة وتيك أواي ومحطات تحضير',
    icon: 'coffee',
    primary_action_title: 'استقبل أول طلب طاولة أو تيك أواي',
    primary_action_route: 'pos',
    terminology: {
      order: 'طلب / شيك',
      customer: 'ضيف / عميل',
      product: 'صنف / وجبة',
      unit: 'طلب',
    },
    enabled_modules: ['pos', 'inventory', 'purchases', 'reports', 'settings', 'shifts', 'users'],
    default_units: ['طلب', 'كوب', 'وجبة'],
    starter_working_hours: {
      days: ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'],
      open_time: '12:00',
      close_time: '23:00',
      closed_days: ['الجمعة'],
      formatted_text: 'السبت، الأحد، الإثنين، الثلاثاء، الأربعاء، الخميس: 12:00 م - 11:00 م | مغلق: الجمعة',
    },
    starter_stations: [
      { name: 'Hot line (المطبخ الساخن)' },
      { name: 'Cold & salads (السلطات والمقبلات)' },
      { name: 'Bar & drinks (بار المشروبات)' },
    ],
    starter_categories: [
      { name: 'المشويات', station: 'Hot line' },
      { name: 'أكلات مصرية', station: 'Hot line' },
      { name: 'السلطات والإضافات', station: 'Cold & salads' },
      { name: 'الحلويات', station: 'Cold & salads' },
      { name: 'المشروبات', station: 'Bar & drinks' },
    ],
  },
  {
    sector_key: 'auto_workshop',
    sector_name: 'ورش إصلاح السيارات',
    sector_tagline: 'أوامر شغل للسيارات مع قطع غيار ومصنعية وفاتورة عند التسليم',
    icon: 'tool',
    primary_action_title: 'استلام سيارة وفتح أمر إصلاح',
    primary_action_route: 'vehicles',
    terminology: {
      order: 'أمر إصلاح سيارة',
      customer: 'مالك السيارة',
      product: 'قطعة غيار / مصنعية',
      unit: 'قطعة / خدمة',
    },
    enabled_modules: ['crm', 'inventory', 'pos', 'commissions', 'purchases', 'reports', 'settings', 'returns', 'shifts', 'users'],
    default_units: ['قطعة', 'لتر', 'خدمة'],
    starter_working_hours: {
      days: ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'],
      open_time: '09:00',
      close_time: '21:00',
      closed_days: ['الجمعة'],
      formatted_text: 'السبت - الخميس: 09:00 ص - 09:00 م | الجمعة: إجازة أسبوعية',
    },
    starter_stations: [
      { name: 'استقبال وفحص السيارات' },
      { name: 'منطقة الإصلاح' },
      { name: 'مخزن قطع الغيار' },
    ],
    starter_categories: [
      { name: 'فحص وتشخيص', station: 'استقبال وفحص السيارات' },
      { name: 'زيوت وفلاتر', station: 'مخزن قطع الغيار' },
      { name: 'فرامل وتعليق', station: 'مخزن قطع الغيار' },
      { name: 'كهرباء سيارات', station: 'منطقة الإصلاح' },
      { name: 'مصنعية وإصلاح', station: 'منطقة الإصلاح' },
    ],
  },
  {
    sector_key: 'subscriptions_gym',
    sector_name: 'صالات رياضية ولياقة (Gym & Wellness)',
    sector_tagline: 'عضويات، باقات حصص تدريب، تجميد اشتراكات وخدمات صحية',
    icon: 'activity',
    primary_action_title: 'تسجيل أول مشترك / عضوية',
    primary_action_route: 'subscriptions',
    terminology: {
      order: 'اشتراك / باقة',
      customer: 'عضو / مشترك',
      product: 'باقة / مكمل غذائي',
      unit: 'اشتراك / جلسة',
    },
    enabled_modules: ['subscriptions', 'pos', 'crm', 'reports', 'settings', 'shifts', 'users'],
    default_units: ['اشتراك', 'جلسة', 'شهر'],
    starter_working_hours: {
      days: ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'],
      open_time: '06:00',
      close_time: '00:00',
      closed_days: [],
      formatted_text: 'طوال الأسبوع: 06:00 ص - 12:00 منتصف الليل (فترات مخصصة)',
    },
    starter_categories: [
      { name: 'عضويات شهرية', station: 'مكتب الاستقبال' },
      { name: 'باقات حصص PT', station: 'صالة التدريب' },
      { name: 'مكملات وسناكس صحي', station: 'البار الصحي' },
      { name: 'جلسات استشفاء', station: 'منطقة الساونا والجاكوزي' },
    ],
  },
  {
    sector_key: 'law_firm',
    sector_name: 'مكاتب محاماة واستشارات قانونية (Law Firm)',
    sector_tagline: 'إدارة ملفات القضايا، الجلسات، التوكيلات، وأمانات الموكلين',
    icon: 'scale',
    primary_action_title: 'سجّل أول ملف قضية',
    primary_action_route: 'cases',
    terminology: {
      order: 'ملف قضية',
      customer: 'موكّل',
      product: 'خدمة قانونية / أتعاب',
      unit: 'جلسة / ساعة',
    },
    enabled_modules: ['cases', 'appointments', 'crm', 'reports', 'settings', 'users', 'salaries'],
    default_units: ['قضية', 'جلسة', 'ساعة استشارة'],
    starter_working_hours: {
      days: ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'],
      open_time: '09:00',
      close_time: '20:00',
      closed_days: ['الجمعة', 'السبت'],
      formatted_text: 'الأحد - الخميس: 09:00 ص - 08:00 م | الجمعة والسبت: عطلة',
    },
    starter_categories: [
      { name: 'قضايا مدنية وتعويضات', station: 'الدائرة المدنية' },
      { name: 'قضايا تجارية وشركات', station: 'المحاكم الاقتصادية' },
      { name: 'قضايا جنائية وجنح', station: 'محاكم الجنايات والجنح' },
      { name: 'قضايا عمالية ومنازعات عمل', station: 'الدوائر العمالية' },
      { name: 'أحوال شخصية وأسرة', station: 'محاكم الأسرة' },
      { name: 'عقود واستشارات سنوية', station: 'الاستشارات والتوثيق' },
    ],
  },
  {
    sector_key: 'salon_barbershop',
    sector_name: 'صالونات وتجميل وحلاقة (Salon & Beauty)',
    sector_tagline: 'كراسي حلاقة وتصفيف، خدمات، باقات، وعمولات الفنيين والمصففين',
    icon: 'scissors',
    primary_action_title: 'افتح شاشة الكراسي والخدمات',
    primary_action_route: 'salon',
    terminology: {
      order: 'فاتورة خدمة وتصفيف',
      customer: 'عميل / زبون',
      product: 'خدمة / باقة تصفيف',
      unit: 'خدمة',
    },
    enabled_modules: ['salon', 'pos', 'commissions', 'appointments', 'crm', 'reports', 'settings', 'shifts', 'users'],
    default_units: ['خدمة', 'جلسة', 'باقة'],
    starter_working_hours: {
      days: ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'],
      open_time: '10:00',
      close_time: '23:00',
      closed_days: [],
      formatted_text: 'طوال أيام الأسبوع: 10:00 ص - 11:00 م',
    },
    starter_stations: [
      { name: 'كراسي التصفيف' },
      { name: 'كراسي الحلاقة' },
      { name: 'قسم العناية والبشرة' },
    ],
    starter_categories: [
      { name: 'قص وتصفيف الشعر', station: 'كراسي التصفيف' },
      { name: 'حلاقة وذقن', station: 'كراسي الحلاقة' },
      { name: 'عناية بالبشرة وتنظيف', station: 'قسم العناية والبشرة' },
      { name: 'صبغات ومواد معالجة', station: 'كراسي التصفيف' },
      { name: 'باقات وبكجات العرسان', station: 'كراسي التصفيف' },
    ],
  },
  {
    sector_key: 'crm',
    sector_name: 'إدارة علاقات العملاء (Customer Relationship Management)',
    sector_tagline: 'قطاع مستقل لإدارة العملاء والشركات والفرص البيعية والتواصل',
    icon: 'users',
    primary_action_title: 'ابدأ بإضافة أول عميل',
    primary_action_route: 'crm',
    terminology: {
      order: 'صفقة / فرصة بيع',
      customer: 'عميل / جهة اتصال',
      product: 'خدمة / عرض سعر',
      unit: 'جهة اتصال',
    },
    enabled_modules: ['crm', 'reports', 'settings', 'users'],
    default_units: ['جهة اتصال', 'شركة', 'صفقة'],
    starter_working_hours: null,
    starter_categories: [],
    starter_stations: [],
  },
  {
    sector_key: 'custom',
    sector_name: 'نشاط تجاري عام (أخرى - Custom)',
    sector_tagline: 'قالب مرن وشامل يتكيف مع أي نشاط تجاري أو خدمي',
    icon: 'grid',
    primary_action_title: 'ابدأ أول عملية في النظام',
    primary_action_route: 'pos',
    terminology: {
      order: 'طلب / فاتورة',
      customer: 'عميل',
      product: 'صنف / منتج',
      unit: 'قطعة',
    },
    enabled_modules: ['pos', 'inventory', 'purchases', 'reports', 'settings', 'shifts', 'users'],
    default_units: ['قطعة', 'خدمة', 'ساعة'],
    starter_working_hours: {
      days: ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'],
      open_time: '09:00',
      close_time: '21:00',
      closed_days: ['الجمعة'],
      formatted_text: 'السبت - الخميس: 09:00 ص - 09:00 م | الجمعة: عطلة',
    },
    starter_categories: [
      { name: 'أصناف عامة', station: 'المستودع الرئيسي' },
      { name: 'خدمات واستشارات', station: 'مكتب العمليات' },
    ],
  },
];

// أسماء الموديولات المسموحة (لازم تطابق system_modules)
const VALID_MODULES = new Set([
  'pos', 'inventory', 'commissions', 'crm', 'purchases',
  'reports', 'settings', 'returns', 'shifts', 'users',
  'subscriptions', 'cases', 'appointments', 'salaries', 'salon',
]);

// القيمة القديمة اللي كانت بتمثل "خدمة" (مخزون وهمي)
const LEGACY_SERVICE_STOCK = 999;

function normalizePreset(preset) {
  const products = (preset.starter_products ?? []).map((product) => {
    const isService = product.stock_quantity >= LEGACY_SERVICE_STOCK;
    return {
      ...product,
      seed_key: `${preset.sector_key}:${product.name}`,
      is_service: isService,
      stock_quantity: isService ? 0 : product.stock_quantity,
      low_stock_threshold: isService ? 0 : product.low_stock_threshold,
    };
  });

  return {
    ...preset,
    starter_stations: preset.starter_stations ?? [],
    starter_addons: preset.starter_addons ?? [],
    starter_products: products,
  };
}

function validatePresets(presets) {
  const errors = [];
  const keys = new Set();

  for (const preset of presets) {
    const key = preset.sector_key;
    if (keys.has(key)) errors.push(`${key}: sector_key مكرر`);
    keys.add(key);

    for (const moduleName of preset.enabled_modules) {
      if (!VALID_MODULES.has(moduleName)) errors.push(`${key}: موديول غير معروف "${moduleName}"`);
    }

    const categoryNames = new Set(preset.starter_categories.map((category) => category.name));
    const seedKeys = new Set();

    for (const product of preset.starter_products) {
      if (!categoryNames.has(product.category_name)) {
        errors.push(`${key}: المنتج "${product.name}" بيشير لفئة مش موجودة "${product.category_name}"`);
      }
      if (seedKeys.has(product.seed_key)) errors.push(`${key}: منتج مكرر "${product.name}"`);
      seedKeys.add(product.seed_key);

      for (const field of ['selling_price', 'purchase_price', 'stock_quantity']) {
        if (typeof product[field] !== 'number' || product[field] < 0) {
          errors.push(`${key}: "${product.name}" قيمة غير صحيحة في ${field}`);
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error('SECTOR_PRESETS غير صالح:\n- ' + errors.join('\n- '));
  }
}

const SECTOR_PRESETS = RAW_SECTOR_PRESETS.map(normalizePreset);
validatePresets(SECTOR_PRESETS);

module.exports = {
  SECTOR_PRESETS,
};
