const permissionGroups = require('./permissions.json');
const defaultRolePermissions = require('./defaultRolePermissions.json');

const GROUP_BY_KEY = new Map(permissionGroups.map((group) => [group.moduleKey, group]));

const SECTOR_NAMES = {
  retail: 'تجزئة وملابس',
  grocery: 'سوبر ماركت وبقالة',
  cafe_restaurant: 'مطاعم وكافيهات',
  auto_workshop: 'ورش إصلاح السيارات',
  subscriptions_gym: 'صالات رياضية وجيم',
  salon_barbershop: 'صالونات وحلاقة وتجميل',
  law_firm: 'مكاتب محاماة واستشارات قانونية',
  crm: 'إدارة علاقات العملاء',
  custom: 'نشاط تجاري عام',
};

const DANGER_WARNINGS = {
  'pos.discount': 'صلاحية خطيرة: تتيح للموظف تطبيق خصومات يدوية على الفواتير مما يؤثر مباشرة على الإيرادات.',
  'pos.refund': 'صلاحية خطيرة: تتيح استرجاع مبالغ نقدية وعمل مرتجعات من الكاشير.',
  'products.delete': 'صلاحية خطيرة: تتيح الحذف النهائي للأصناف والمنتجات من النظام.',
  'inventory.adjust': 'صلاحية خطيرة: تتيح تعديل وتسوية أرصدة المخزون يدويًا خارج فواتير البيع والشراء.',
  'sales.refund': 'صلاحية خطيرة: تتيح استرجاع فاتورة مغلقة ورد قيمتها المالية.',
  'customers.delete': 'صلاحية خطيرة: تتيح حذف ملفات العملاء وسجلاتهم من النظام.',
  'subscriptions.freeze': 'صلاحية خطيرة: تتيح تجميد أو إيقاف اشتراكات الأعضاء وتمديد صلاحيتها.',
  'commissions.manage': 'صلاحية خطيرة: تتيح تعديل نسب وقواعد احتساب عمولات الموظفين.',
  'settings.manage': 'صلاحية خطيرة جدًا: تتيح تعديل إعدادات النظام والأمان والنسخ الاحتياطي والصلاحيات الحرجة.',
  'enterprise.manage': 'صلاحية خطيرة جدًا: تتيح تعديل وحدات النظام والأنماط وقواعد الأتمتة.',
  'team.manage': 'صلاحية خطيرة: تتيح إضافة وتعديل وإيقاف حسابات الموظفين.',
  'roles.manage': 'صلاحية خطيرة جدًا: تتيح تعديل الأدوار ومنح الصلاحيات للموظفين.',
  'cases.view_all': 'صلاحية خطيرة: تتيح الاطلاع على جميع ملفات القضايا بالمكتب بما فيها القضايا السرية.',
  'cases.delete': 'صلاحية خطيرة: تتيح حذف ملفات القضايا أو الجلسات أو المستندات القانونية.',
  'workshop.costs': 'صلاحية خطيرة: تكشف أسعار شراء قطع الغيار وتكلفة الساعة وأرباح أوامر الشغل وتتيح طلب القطع من الموردين.',
};

const CORE_COMMERCE_MODULES = [
  'pos', 'inventory', 'sales', 'customers', 'procurement', 'shifts',
  'promotions', 'reports', 'team', 'attendance', 'leaves', 'ai',
  'settings', 'enterprise', 'roles',
];

const SECTOR_PERMISSION_PROFILES = {
  grocery: {
    moduleKeys: CORE_COMMERCE_MODULES,
    moduleOverrides: {
      pos: {
        moduleName: 'شاشة الكاشير السريع والميزان (POS)',
        description: 'نقطة البيع السريعة وباركود الميزان الإلكتروني',
        labels: {
          'pos.view': 'فتح شاشة الكاشير والميزان',
          'pos.sell': 'إتمام فاتورة بيع سريعة',
        },
      },
      inventory: {
        moduleName: 'السلع والتشغيلات والصلاحية والمخزون',
        description: 'السلع، تواريخ الانتهاء، الوحدات المتعددة، والجرد',
        labels: {
          'products.view': 'عرض السلع والأسعار ووحدات القياس',
          'products.create': 'إضافة سلعة أو وحدة قياس جديدة',
          'products.edit': 'تعديل الأسعار وباركود الميزان والسلع',
          'products.delete': 'حذف سلعة',
          'inventory.adjust': 'تسوية الجرد وإعدام تشغيلات منتهية الصلاحية',
        },
      },
      procurement: {
        moduleName: 'الموردون وفواتير التوريد',
        description: 'موردو البضاعة وفواتير التوريد والمشتريات',
      },
    },
    defaultRolePermissions: {
      cashier: [...defaultRolePermissions.cashier],
      manager: [...defaultRolePermissions.manager.filter((p) => !p.startsWith('subscriptions.'))],
    },
  },

  subscriptions_gym: {
    moduleKeys: [
      'subscriptions', 'appointments', 'customers', 'pos', 'inventory',
      'sales', 'shifts', 'reports', 'team', 'attendance', 'leaves',
      'settings', 'roles',
    ],
    moduleOverrides: {
      subscriptions: {
        moduleName: 'العضويات والاشتراكات وبوابة الجيم',
        description: 'بوابة الدخول (QR)، تحصيل الاشتراكات، الباقات، والتجميد',
        labels: {
          'subscriptions.view': 'فتح بوابة الاستقبال (QR) وسجل الحضور والأعضاء',
          'subscriptions.manage': 'تحصيل وتجديد الاشتراكات وإدارة الباقات والمدربين',
          'subscriptions.freeze': 'تجميد أو إيقاف اشتراك عضو',
        },
      },
      appointments: {
        moduleName: 'جدول الحصص والتدريب الشخصي (PT)',
        description: 'حجز الحصص الجماعية وجلسات التدريب الشخصي',
        labels: {
          'appointments.view': 'عرض جدول الحصص والمواعيد',
          'appointments.manage': 'إدارة الحصص وحجز جلسات المدربين',
        },
      },
      customers: {
        moduleName: 'الأعضاء والمشتركون',
        description: 'ملفات الأعضاء وسجل الزيارات والقياسات',
        labels: {
          'customers.view': 'عرض ملفات الأعضاء',
          'customers.create': 'تسجيل عضو جديد',
          'customers.edit': 'تعديل بيانات عضو',
          'customers.delete': 'حذف ملف عضو',
        },
      },
      pos: {
        moduleName: 'مبيعات المكملات والمشروبات (POS)',
        description: 'نقطة بيع المكملات والمنتجات الرياضية',
        hiddenPermissions: ['pos.refund'],
      },
      inventory: {
        moduleName: 'المكملات ومنتجات النادي',
        description: 'المنتجات والمكملات وأرصدة النادي',
        hiddenPermissions: ['inventory.transfer', 'inventory.manage'],
      },
      sales: {
        moduleName: 'سجل فواتير النادي',
        description: 'أرشيف مبيعات المكملات والمشروبات',
        hiddenPermissions: ['sales.refund'],
      },
      shifts: {
        moduleName: 'ورديات الاستقبال والدرج',
        description: 'فتح وإغلاق وردية الاستقبال',
      },
      reports: {
        moduleName: 'تقارير النادي والاشتراكات',
        description: 'لوحات أداء الاشتراكات والحضور والمبيعات',
      },
    },
    defaultRolePermissions: {
      cashier: [
        'pos.view', 'pos.sell', 'shifts.view', 'shifts.manage',
        'subscriptions.view', 'subscriptions.manage', 'appointments.view',
        'customers.view', 'customers.create',
      ],
      manager: [
        'subscriptions.view', 'subscriptions.manage', 'subscriptions.freeze',
        'appointments.view', 'appointments.manage',
        'pos.view', 'pos.sell', 'pos.discount', 'shifts.view', 'shifts.manage',
        'sales.view', 'products.view', 'products.create', 'products.edit',
        'inventory.view', 'customers.view', 'customers.create', 'customers.edit',
        'reports.view', 'team.view', 'team.manage',
        'attendance.view', 'attendance.manage', 'leaves.view', 'leaves.manage',
      ],
    },
  },

  auto_workshop: {
    moduleKeys: [
      'workshop', 'pos', 'inventory', 'sales', 'customers', 'procurement',
      'shifts', 'team', 'attendance', 'leaves', 'ai', 'settings',
      'enterprise', 'roles',
    ],
    moduleOverrides: {
      pos: {
        moduleName: 'الكاشير وتحصيل أوامر الشغل (POS)',
        description: 'تحصيل فواتير الصيانة والبيع المباشر',
        labels: {
          'pos.view': 'فتح شاشة الكاشير وتحصيل أوامر الشغل',
          'pos.sell': 'تحصيل أمر شغل أو إتمام فاتورة بيع',
        },
      },
      inventory: {
        moduleName: 'قطع الغيار والمخزون',
        description: 'كتالوج قطع الغيار والمصنعيات والأرصدة',
        labels: {
          'products.view': 'عرض قطع الغيار والخدمات',
          'products.create': 'إضافة قطعة غيار أو خدمة جديدة',
          'products.edit': 'تعديل بيانات وأسعار قطع الغيار',
          'products.delete': 'حذف قطعة غيار أو خدمة',
        },
      },
      customers: {
        moduleName: 'ملاك السيارات والعملاء',
        description: 'ملفات ملاك المركبات وسجل الصيانة والآجل',
        labels: {
          'customers.view': 'عرض ملفات ملاك السيارات',
          'customers.create': 'إضافة مالك سيارة جديد',
          'customers.edit': 'تعديل بيانات مالك السيارة',
          'customers.delete': 'حذف ملف عميل',
        },
      },
      procurement: {
        moduleName: 'الموردون ومشتريات قطع الغيار',
        description: 'موردو القطع وفواتير الشراء',
      },
    },
    defaultRolePermissions: {
      cashier: [
        'pos.view', 'pos.sell', 'shifts.view', 'shifts.manage',
        'products.view', 'customers.view', 'customers.create', 'workshop.view',
      ],
      manager: [
        'workshop.view', 'workshop.manage', 'workshop.reminders', 'workshop.reports',
        'pos.view', 'pos.sell', 'pos.discount', 'pos.refund',
        'shifts.view', 'shifts.manage', 'sales.view',
        'products.view', 'products.create', 'products.edit', 'products.delete',
        'inventory.view', 'customers.view', 'customers.create', 'customers.edit',
        'team.view', 'team.manage',
        'attendance.view', 'attendance.manage', 'leaves.view', 'leaves.manage',
      ],
    },
  },

  cafe_restaurant: {
    moduleKeys: CORE_COMMERCE_MODULES,
    moduleOverrides: {
      pos: {
        moduleName: 'شاشة الكاشير والمطبخ والطاولات (POS)',
        description: 'الطلبات، شاشة المطبخ (KDS)، حجز الطاولات، والتوصيل',
        labels: {
          'pos.view': 'فتح شاشة الكاشير والمطبخ والطاولات والتوصيل',
          'pos.sell': 'تسجيل الطلبات وتحديث حالات المطبخ',
          'pos.refund': 'إلغاء طلب مطبخ أو عمل مرتجع',
        },
      },
      inventory: {
        moduleName: 'المنيو والمكونات والمخزون والهالك',
        description: 'أطباق المنيو، المكونات، الجرد، وتسجيل الهالك',
        labels: {
          'products.view': 'عرض المنيو والأصناف',
          'products.create': 'إضافة طبق أو مكون جديد',
          'products.edit': 'تعديل المنيو والوصفات والأسعار',
          'products.delete': 'حذف صنف من المنيو',
          'inventory.adjust': 'تسجيل الهالك وتسوية جرد المطبخ',
        },
      },
      reports: {
        moduleName: 'التقارير وتكلفة الوجبات',
        description: 'لوحات الأداء، تكلفة الوجبات (Food Cost)، والتوصيات',
        labels: {
          'reports.view': 'عرض تقارير المبيعات وتكلفة الوجبات',
        },
      },
    },
    defaultRolePermissions: {
      cashier: [...defaultRolePermissions.cashier],
      manager: [
        ...defaultRolePermissions.manager.filter((p) => !p.startsWith('subscriptions.')),
        'inventory.adjust',
      ],
    },
  },

  retail: {
    moduleKeys: CORE_COMMERCE_MODULES,
    defaultRolePermissions: {
      cashier: [...defaultRolePermissions.cashier],
      manager: [...defaultRolePermissions.manager.filter((p) => !p.startsWith('subscriptions.'))],
    },
  },

  salon_barbershop: {
    moduleKeys: [
      'pos', 'subscriptions', 'commissions', 'inventory', 'sales', 'customers',
      'shifts', 'promotions', 'reports', 'team', 'attendance', 'leaves', 'ai',
      'settings', 'enterprise', 'roles',
    ],
    moduleOverrides: {
      pos: {
        moduleName: 'كراسي الصالون والخدمات والكاشير',
        description: 'إدارة الكراسي، حجز الجلسات، والتحصيل',
        labels: {
          'pos.view': 'فتح شاشة الكراسي والخدمات والكاشير',
          'pos.sell': 'إتمام فاتورة خدمة وربط الكرسي',
        },
      },
      subscriptions: {
        moduleName: 'باقات وكروت الزيارات',
        description: 'اشتراكات الباقات وعدد الزيارات',
      },
      commissions: {
        moduleName: 'عمولات المصففين والحلاقين',
        description: 'حساب نسب العمولات والبقشيش',
      },
      inventory: {
        moduleName: 'الخدمات ومنتجات العناية',
        description: 'كتالوج الخدمات ومنتجات البيع والمخزون',
        hiddenPermissions: ['inventory.transfer', 'inventory.manage'],
      },
    },
    defaultRolePermissions: {
      cashier: [
        'pos.view', 'pos.sell', 'shifts.view', 'shifts.manage',
        'products.view', 'subscriptions.view', 'customers.view', 'customers.create',
      ],
      manager: [
        'pos.view', 'pos.sell', 'pos.discount', 'pos.refund',
        'shifts.view', 'shifts.manage', 'sales.view',
        'products.view', 'products.create', 'products.edit', 'products.delete',
        'inventory.view', 'subscriptions.view', 'subscriptions.manage',
        'commissions.view', 'promotions.view', 'customers.view', 'customers.create', 'customers.edit',
        'reports.view', 'team.view', 'team.manage',
        'attendance.view', 'attendance.manage', 'leaves.view', 'leaves.manage',
      ],
    },
  },

  law_firm: {
    moduleKeys: [
      'cases', 'appointments', 'customers', 'procurement', 'shifts', 'reports',
      'team', 'attendance', 'leaves', 'ai', 'settings', 'enterprise', 'roles',
    ],
    moduleOverrides: {
      customers: {
        moduleName: 'الموكلون والتوكيلات',
        description: 'ملفات الموكلين والأتعاب والمستندات',
        labels: {
          'customers.view': 'عرض ملفات الموكلين',
          'customers.create': 'إضافة موكّل جديد',
          'customers.edit': 'تعديل بيانات الموكّل والتوكيلات',
          'customers.delete': 'حذف ملف موكّل',
        },
      },
      appointments: {
        moduleName: 'المواعيد وجلسات الاستشارة',
        description: 'مواعيد المكتب واستقبال الموكلين',
      },
      procurement: {
        moduleName: 'الموردون والمصروفات',
        description: 'الجهات المتعاقدة والمصروفات الإدارية',
        hiddenPermissions: ['purchases.view', 'purchases.manage'],
      },
      shifts: {
        moduleName: 'الخزينة والورديات',
        description: 'متابعة الخزينة والتحصيل',
      },
      reports: {
        moduleName: 'التقارير القانونية والمالية',
        description: 'تقارير القضايا والأتعاب والأداء',
      },
    },
    defaultRolePermissions: {
      cashier: [
        'cases.view', 'appointments.view', 'customers.view', 'customers.create',
        'shifts.view', 'shifts.manage',
      ],
      manager: [
        'cases.view', 'cases.manage', 'appointments.view', 'appointments.manage',
        'customers.view', 'customers.create', 'customers.edit',
        'shifts.view', 'shifts.manage', 'reports.view',
        'team.view', 'team.manage', 'attendance.view', 'attendance.manage',
        'leaves.view', 'leaves.manage',
      ],
    },
  },

  crm: {
    moduleKeys: [
      'customers', 'reports', 'team', 'attendance', 'leaves', 'ai',
      'settings', 'enterprise', 'roles',
    ],
    moduleOverrides: {
      customers: {
        moduleName: 'العملاء والصفقات وعروض الأسعار (CRM)',
        description: 'جهات الاتصال، خط المبيعات، الحملات، وعروض الأسعار',
        labels: {
          'customers.view': 'عرض العملاء والفرص والتقويم',
          'customers.create': 'إضافة عميل أو فرصة أو عرض سعر',
          'customers.edit': 'تعديل مراحل الصفقات والحملات',
          'customers.delete': 'حذف عميل',
        },
      },
      reports: {
        moduleName: 'تقارير وتحليلات CRM',
        description: 'مؤشرات الأداء والتحويل وأنشطة الفريق',
      },
    },
    defaultRolePermissions: {
      cashier: ['customers.view', 'customers.create', 'customers.edit'],
      manager: [
        'customers.view', 'customers.create', 'customers.edit',
        'reports.view', 'reports.export', 'team.view', 'team.manage',
        'attendance.view', 'attendance.manage', 'leaves.view', 'leaves.manage',
      ],
    },
  },

  custom: {
    moduleKeys: [
      'pos', 'inventory', 'sales', 'customers', 'subscriptions', 'commissions',
      'procurement', 'shifts', 'appointments', 'promotions', 'reports',
      'team', 'attendance', 'leaves', 'ai', 'settings', 'enterprise', 'roles',
    ],
    defaultRolePermissions: {
      cashier: [...defaultRolePermissions.cashier],
      manager: [...defaultRolePermissions.manager],
    },
  },
};

function normalizeSectorKey(rawKey) {
  if (!rawKey) return 'retail';
  return SECTOR_PERMISSION_PROFILES[rawKey] ? rawKey : 'retail';
}

function getSectorPermissionCatalog(rawSectorKey) {
  const sectorKey = normalizeSectorKey(rawSectorKey);
  const profile = SECTOR_PERMISSION_PROFILES[sectorKey] || SECTOR_PERMISSION_PROFILES.retail;
  const overrides = profile.moduleOverrides || {};

  const groups = profile.moduleKeys
    .map((key) => GROUP_BY_KEY.get(key))
    .filter(Boolean)
    .map((baseGroup) => {
      const override = overrides[baseGroup.moduleKey];
      if (!override) return baseGroup;
      const hidden = new Set(override.hiddenPermissions || []);
      const permissions = baseGroup.permissions.filter((p) => !hidden.has(p));
      const sensitive = (baseGroup.sensitive || []).filter((p) => !hidden.has(p));
      return {
        ...baseGroup,
        moduleName: override.moduleName || baseGroup.moduleName,
        description: override.description || baseGroup.description,
        permissions,
        sensitive,
        labels: { ...(baseGroup.labels || {}), ...(override.labels || {}) },
      };
    })
    .filter((group) => group.permissions.length > 0);

  const allPermissions = groups.flatMap((group) => group.permissions);
  const sensitive = [...new Set(groups.flatMap((group) => group.sensitive || []))];
  const labels = Object.assign({}, ...groups.map((group) => group.labels || {}));
  const dangerWarnings = {};
  for (const permission of sensitive) {
    dangerWarnings[permission] = DANGER_WARNINGS[permission]
      || `صلاحية خطيرة: تمنح وصولًا حساسًا في «${labels[permission] || permission}».`;
  }

  return {
    sectorKey,
    sectorName: SECTOR_NAMES[sectorKey] || SECTOR_NAMES.retail,
    groups,
    allPermissions,
    sensitive,
    dangerWarnings,
    labels,
    defaultRolePermissions: profile.defaultRolePermissions || defaultRolePermissions,
  };
}

module.exports = {
  SECTOR_NAMES,
  DANGER_WARNINGS,
  SECTOR_PERMISSION_PROFILES,
  normalizeSectorKey,
  getSectorPermissionCatalog,
};
