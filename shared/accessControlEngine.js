/**
 * Unified Access Control Engine (DAC, MAC, ABAC, Rule-BAC)
 * محرك شامل للتحكم بالوصول الأمني يدعم كافة القطاعات (ورش سيارات، جيم، مطاعم، تجزئة، بقالة، محاماة، صالونات، CRM)
 */

// 1. MAC (Mandatory Access Control) Security Classifications
const MAC_LEVELS = {
  PUBLIC: 1,       // متاح للجميع (الأسعار العامة، شاشة الدخول)
  INTERNAL: 2,     // خاص بالموظفين (المواعيد، الورديات، الفواتير العادية)
  CONFIDENTIAL: 3, // سري (بيانات المرضى الطبية، ملفات القضايا، عمولات الموظفين، تقارير الأرباح)
  RESTRICTED: 4,   // سري للغاية (الرواتب، المفاتيح الأمنية، إدارة الأدوار، إعدادات النظام، التصدير الشامل)
};

const DEFAULT_ROLE_CLEARANCE = {
  admin: MAC_LEVELS.RESTRICTED,      // المستوى 4 (أعلى تصريح)
  manager: MAC_LEVELS.CONFIDENTIAL,  // المستوى 3
  lawyer: MAC_LEVELS.CONFIDENTIAL,   // المستوى 3 (محاماة واستشارات)
  senior_partner: MAC_LEVELS.CONFIDENTIAL, // المستوى 3 (شريك محاماة)
  engineer: MAC_LEVELS.CONFIDENTIAL, // المستوى 3 (مهندس صيانة ورش)
  workshop_engineer: MAC_LEVELS.CONFIDENTIAL, // المستوى 3 (مهندس استقبال ورشة)
  accountant: MAC_LEVELS.CONFIDENTIAL, // المستوى 3 (حسابات وأرباح)
  shift_supervisor: MAC_LEVELS.CONFIDENTIAL, // المستوى 3 (مشرف وردية)
  inventory_manager: MAC_LEVELS.CONFIDENTIAL, // المستوى 3 (مسؤول مخزون)
  crm_supervisor: MAC_LEVELS.CONFIDENTIAL, // المستوى 3 (مشرف مبيعات CRM)
  cashier: MAC_LEVELS.INTERNAL,      // المستوى 2 (كاشير نقطة بيع)
  receptionist: MAC_LEVELS.INTERNAL, // المستوى 2 (استقبال وحجوزات)
  mechanic: MAC_LEVELS.INTERNAL,     // المستوى 2 (فني ورشة)
  parts_keeper: MAC_LEVELS.INTERNAL, // المستوى 2 (أمين مخزن قطع غيار)
  stock_clerk: MAC_LEVELS.INTERNAL,  // المستوى 2 (مسؤول مخزون)
  sales_rep: MAC_LEVELS.INTERNAL,    // المستوى 2 (بائع)
  sales_agent: MAC_LEVELS.INTERNAL,  // المستوى 2 (مسؤول مبيعات CRM)
  stylist: MAC_LEVELS.INTERNAL,      // المستوى 2 (مصفف صالون)
  barber: MAC_LEVELS.INTERNAL,       // المستوى 2 (حلاق)
  coach: MAC_LEVELS.INTERNAL,        // المستوى 2 (مدرب جيم)
  trainer: MAC_LEVELS.INTERNAL,      // المستوى 2 (مدرب لياقة)
  chef: MAC_LEVELS.INTERNAL,         // المستوى 2 (شيف مطبخ)
  waiter: MAC_LEVELS.INTERNAL,       // المستوى 2 (ويتر صالة)
  legal_assistant: MAC_LEVELS.INTERNAL, // المستوى 2 (مساعد قانوني)
  guest: MAC_LEVELS.PUBLIC,          // المستوى 1 (ضيف)
};

// 2. DAC (Discretionary Access Control)
// يتحقق من ملكية السجل (Resource Ownership) أو التفويض المباشر (Explicit ACL)
function evaluateDAC(subject, resource, action = 'read') {
  if (!subject || !resource) {
    return { allowed: false, reason: 'بيانات الفاعل أو المورد غير مكتملة' };
  }

  // المدير العام يملك تجاوزاً تقديرياً كمالك للنظام بأكمله
  if (subject.role === 'admin' && !subject.systemRoleKey) {
    return { allowed: true, reason: 'مالك النظام الإداري (System Owner)' };
  }

  const subjectId = String(subject.id);
  const resourceOwnerId = resource.ownerId ? String(resource.ownerId) : null;
  const resourceCreatorId = resource.createdBy ? String(resource.createdBy) : null;

  // إذا كان المستخدم هو مالك السجل المباشر
  if (resourceOwnerId && resourceOwnerId === subjectId) {
    return { allowed: true, reason: 'المالك المباشر للمورد (Resource Owner)' };
  }
  if (resourceCreatorId && resourceCreatorId === subjectId) {
    return { allowed: true, reason: 'منشئ السجل (Resource Creator)' };
  }

  // فحص قائمة الوصول التقديرية الممنوحة (Discretionary ACL)
  const acl = resource.acl || resource.delegatedUsers || [];
  const delegation = acl.find((entry) => {
    if (typeof entry === 'string' || typeof entry === 'number') {
      return String(entry) === subjectId;
    }
    return String(entry.userId) === subjectId;
  });

  if (delegation) {
    const grantedActions = typeof delegation === 'object' && delegation.actions
      ? delegation.actions
      : ['read', 'write'];
    if (grantedActions.includes('*') || grantedActions.includes(action)) {
      return { allowed: true, reason: 'مفوض تقديرياً من مالك السجل (Delegated ACL)' };
    }
  }

  return { allowed: false, reason: 'المستخدم ليس مالكاً للمورد ولم يحصل على تفويض تقديري' };
}

function hasExplicitPermission(subject, permission) {
  if (!permission) return false;
  const perms = subject?.permissions;
  if (!Array.isArray(perms)) return false;
  if (perms.includes('*') || perms.includes(permission)) return true;
  if (!permission.endsWith('.view')) return false;
  const prefix = `${permission.slice(0, -'.view'.length)}.`;
  return perms.some((granted) => granted.startsWith(prefix) && granted !== permission);
}

// 3. MAC (Mandatory Access Control)
// تطبيق قواعد Bell-LaPadula الصارمة: لا قراءة لمستوى أعلى (No Read Up)، ولا كتابة لمستوى أدنى (No Write Down)
function evaluateMAC(subject, resource, action = 'read') {
  const defaultRoleClearance = DEFAULT_ROLE_CLEARANCE[subject?.role]
    || (subject?.role && subject.role !== 'guest' ? MAC_LEVELS.INTERNAL : MAC_LEVELS.PUBLIC);
  let userClearance = subject?.clearanceLevel || defaultRoleClearance;
  const resourceClassification = resource?.classification || MAC_LEVELS.INTERNAL;
  if (resourceClassification <= MAC_LEVELS.CONFIDENTIAL && hasExplicitPermission(subject, resource?.requiredPermission)) {
    userClearance = Math.max(userClearance, MAC_LEVELS.CONFIDENTIAL);
  }

  // Simple Security Property (No Read Up):
  if (action === 'read' || action === 'view' || action === 'list') {
    if (userClearance < resourceClassification) {
      return {
        allowed: false,
        breach: true,
        reason: `مستوى التصريح الأمني للمستخدم (${userClearance}) أقل من تصنيف السجل الإجباري (${resourceClassification})`,
      };
    }
    return { allowed: true, reason: 'التصريح الأمني الإجباري كافٍ للقراءة' };
  }

  // *-Property (Star Property / Integrity):
  if (userClearance < resourceClassification) {
    return {
      allowed: false,
      breach: true,
      reason: `محاولة تعديل مورد ذو تصنيف إجباري أعلى (${resourceClassification}) من تصريح المستخدم (${userClearance})`,
    };
  }

  return { allowed: true, reason: 'تم اجتياز متطلبات التحكم الإجباري MAC' };
}

// 4. ABAC (Attribute-Based Access Control)
// اتخاذ القرار بناءً على سياق وخصائص الفاعل، المورد، الإجراء، والبيئة عبر كافة القطاعات
function evaluateABAC(subject, resource, action, environment = {}) {
  const role = subject?.role || 'cashier';
  const sector = environment.sector || resource?.sector || subject?.sector || 'general';

  // فحص خصائص البيئة (Environment Attributes)
  const isShiftActive = Boolean(environment.hasActiveShift);

  // 2. قطاع ورش صيانة السيارات (Auto Workshop):
  if (sector === 'auto_workshop') {
    // الفني والمهندس يملكان صلاحية الفحص، بينما تسليم السيارة يتطلب تسوية مالية
    if ((role === 'mechanic' || role === 'technician') && (action === 'deliver_vehicle' || action === 'close_order')) {
      if (!resource?.isPaid && !environment.isManagerOverride) {
        return { allowed: false, reason: 'لا يمكن للفني تسليم السيارة للعميل قبل السداد التام في الحسابات' };
      }
    }
  }

  // 3. قطاع الجيم والاشتراكات (Subscriptions Gym):
  if (sector === 'subscriptions_gym') {
    // فحص بوابة الدخول: منع دخول المشترك إذا كان اشتراكه مجمداً أو منتهي الصلاحية
    if (action === 'gate_checkin' && (resource?.isFrozen || resource?.isExpired)) {
      return { allowed: false, reason: 'الاشتراك مجمد أو منتهي الصلاحية ولا يسمح بالدخول عبر البوابة' };
    }
  }

  // 4. قطاع المطاعم والكافيهات (Cafe & Restaurant):
  if (sector === 'cafe_restaurant') {
    // الويتر لا يمكنه إلغاء وجبة دخلت مرحلة التجهيز في المطبخ بدون اعتماد الشيف أو المدير
    if (role === 'waiter' && action === 'void_item' && resource?.isCooking) {
      return { allowed: false, reason: 'الوجبة قيد التجهيز في المطبخ وتتطلب إذن مشرف لإلغائها' };
    }
  }

  // 5. قطاع مكاتب المحاماة (Law Firm):
  if (sector === 'law_firm') {
    // المساعد القانوني لا يمكنه حذف وثائق القضايا أو الاطلاع على مبالغ الصلح السرية
    if (role === 'legal_assistant' && (action === 'delete_document' || action === 'view_settlement')) {
      return { allowed: false, reason: 'المستندات القانونية ومبالغ الصلح تتطلب صلاحية المحامي الموكل' };
    }
  }

  // 6. قطاع التجزئة والبقالة (Retail & Grocery):
  if (sector === 'grocery' || sector === 'retail') {
    // منع بيع الدفعات منتهية الصلاحية
    if (action === 'sell_batch' && resource?.isExpired) {
      return { allowed: false, reason: 'الصنف منتهي الصلاحية وممنوع بيعه نظامياً' };
    }
  }

  // قاعدة عامة: العمليات المالية للكاشير تتطلب وردية عمل نشطة
  if (role === 'cashier' && (action === 'create_invoice' || action === 'refund') && !isShiftActive) {
    return {
      allowed: false,
      breach: false,
      reason: 'العمليات المالية للكاشير تتطلب وجود وردية عمل مفتوحة ونشطة',
    };
  }

  return { allowed: true, reason: 'اجتياز تدقيق الخصائص والسياق ABAC' };
}

// 5. Rule-BAC (Rule-Based Access Control)
// قواعد أعمال قطاعية صارمة تمنع التجاوزات وتطلق التراجع التلقائي (Rollback) وحذف الـ JWT
const DEFAULT_RULES = [
  // قاعدة 1: حظر العبث بشاشات وإعدادات الإدارة (شامل لكافة القطاعات)
  {
    id: 'RULE_NO_UNAUTHORIZED_ADMIN_TAMPERING',
    name: 'حظر العبث بشاشات وإعدادات الإدارة',
    sector: 'all',
    severity: 'critical',
    evaluate: (subject, resource, action) => {
      const isRestrictedTarget = resource?.type === 'admin_settings'
        || resource?.type === 'users_management'
        || resource?.type === 'salaries'
        || resource?.type === 'roles_permissions';
      if (isRestrictedTarget && subject && subject.role !== 'admin') { // no session at all is just "not logged in", not tampering
        return {
          passed: false,
          breach: true,
          requiresRollback: true,
          reason: 'محاولة عبث محظورة بقسم الإدارة أو الرواتب من مستخدم غير مصرح به',
        };
      }
      return { passed: true };
    },
  },
  // قاعدة 2: سقف الاسترداد المالي للكاشير (شامل لكافة القطاعات)
  {
    id: 'RULE_REFUND_LIMIT_APPROVAL',
    name: 'سقف الاسترداد المالي للكاشير',
    sector: 'all',
    severity: 'high',
    evaluate: (subject, resource, action) => {
      if (action === 'refund' && subject?.role === 'cashier') {
        const amount = Number(resource?.amount || 0);
        const maxThreshold = 1000;
        if (amount > maxThreshold && !resource?.managerApproved) {
          return {
            passed: false,
            breach: false,
            requiresRollback: true,
            reason: `استرداد مبلغ (${amount} ج.م) يتجاوز الحد المسموح (${maxThreshold} ج.م) ويتطلب موافقة المدير`,
          };
        }
      }
      return { passed: true };
    },
  },
  // قاعدة 4: ورش السيارات - حظر تسليم السيارة دون فحص فني واعتماد الحسابات
  {
    id: 'RULE_AUTO_WORKSHOP_WORK_ORDER_STATUS',
    name: 'حظر إنهاء أمر الشغل دون تسوية مالية',
    sector: 'auto_workshop',
    severity: 'high',
    evaluate: (subject, resource, action) => {
      if (action === 'close_work_order' && (!resource?.isInspected || !resource?.isSettled)) {
        return {
          passed: false,
          breach: false,
          requiresRollback: true,
          reason: 'لا يمكن إغلاق أمر الشغل وتسليم السيارة قبل إتمام الفحص الفني والسداد',
        };
      }
      return { passed: true };
    },
  },
  // قاعدة 5: المطاعم - حظر حذف طلبات المطبخ بعد إرسالها للطهي
  {
    id: 'RULE_RESTAURANT_KITCHEN_VOID',
    name: 'حظر إلغاء طلبات المطبخ النشطة',
    sector: 'cafe_restaurant',
    severity: 'high',
    evaluate: (subject, resource, action) => {
      if (action === 'void_kitchen_order' && resource?.isSentToKitchen && subject?.role !== 'manager' && subject?.role !== 'admin') {
        return {
          passed: false,
          breach: true,
          requiresRollback: true,
          reason: 'إلغاء الطلب بعد إرساله للمطبخ يتطلب اعتماد المشرف لمنع الهدر والتلاعب',
        };
      }
      return { passed: true };
    },
  },
  // قاعدة 6: الجيم - منع تمرير أعضاء منتهي الاشتراك
  {
    id: 'RULE_GYM_MEMBERSHIP_GATE_CHECK',
    name: 'حظر عبور بوابة الجيم للاشتراكات المنتهية',
    sector: 'subscriptions_gym',
    severity: 'medium',
    evaluate: (subject, resource, action) => {
      if (action === 'gate_pass' && (resource?.isExpired || resource?.isFrozen)) {
        return {
          passed: false,
          breach: false,
          requiresRollback: true,
          reason: 'عضوية الجيم غير نشطة (منتهية أو مجمدة)',
        };
      }
      return { passed: true };
    },
  },
  // قاعدة 7: مكاتب المحاماة - حظر حذف القضايا والجلسات
  {
    id: 'RULE_LAW_FIRM_CASE_DELETION',
    name: 'حظر حذف ملفات القضايا لغير الشركاء والمدير',
    sector: 'law_firm',
    severity: 'critical',
    evaluate: (subject, resource, action) => {
      if (action === 'delete_case' && subject?.role !== 'admin' && subject?.role !== 'partner') {
        return {
          passed: false,
          breach: true,
          requiresRollback: true,
          reason: 'حذف ملفات القضايا محظور قطعياً إلا للمدير أو المحامي الشريك',
        };
      }
      return { passed: true };
    },
  },
  // قاعدة 8: الصالونات - حظر التلاعب بنسب العمولات
  {
    id: 'RULE_SALON_COMMISSION_TAMPERING',
    name: 'حظر تعديل نسب عمولات المصففين',
    sector: 'salon_barbershop',
    severity: 'high',
    evaluate: (subject, resource, action) => {
      if (action === 'edit_commission_rate' && subject?.role !== 'admin' && subject?.role !== 'manager') {
        return {
          passed: false,
          breach: true,
          requiresRollback: true,
          reason: 'تعديل عمولات الخدمات مقتصر على الإدارة فقط',
        };
      }
      return { passed: true };
    },
  },
  // قاعدة 9: البقالة والسوبرماركت - منع بيع الصلاحيات المنتهية
  {
    id: 'RULE_GROCERY_EXPIRY_SALE',
    name: 'منع بيع السلع منتهية الصلاحية',
    sector: 'grocery',
    severity: 'high',
    evaluate: (subject, resource, action) => {
      if (action === 'sell_batch' && resource?.isExpired) {
        return {
          passed: false,
          breach: false,
          requiresRollback: true,
          reason: 'ممنوع بيع دفعة منتج منتهية الصلاحية لحماية المستهلك',
        };
      }
      return { passed: true };
    },
  },
  // قاعدة 10: الـ CRM - حظر التصدير الجماعي لبيانات العملاء
  {
    id: 'RULE_CRM_BULK_EXPORT',
    name: 'حظر تصدير قاعدة العملاء للموظفين العاديين',
    sector: 'crm',
    severity: 'critical',
    evaluate: (subject, resource, action) => {
      if (action === 'export_clients' && subject?.role !== 'admin' && subject?.role !== 'manager') {
        return {
          passed: false,
          breach: true,
          requiresRollback: true,
          reason: 'تصدير جهات اتصال العملاء محظور لحماية سرية العملاء من التسريب',
        };
      }
      return { passed: true };
    },
  },
];

function evaluateRuleBAC(subject, resource, action, environment = {}, customRules = []) {
  const rules = [...DEFAULT_RULES, ...customRules];

  for (const rule of rules) {
    const result = rule.evaluate(subject, resource, action, environment);
    if (!result.passed) {
      return {
        allowed: false,
        ruleId: rule.id,
        ruleName: rule.name,
        breach: Boolean(result.breach),
        requiresRollback: Boolean(result.requiresRollback),
        reason: result.reason || `فشل اجتياز القاعدة الأسبوعية: ${rule.name}`,
      };
    }
  }

  return { allowed: true, reason: 'تم اجتياز كافة القواعد الصارمة Rule-BAC بنجاح' };
}

// 6. المحرك الموحد الشامل (Unified Access Control Engine)
function evaluateAccessControl({ subject, resource, action = 'read', environment = {}, customRules = [] }) {
  // فحص مدير النظام الأساسي (Bypass للـ Admin العام غير المقيد)
  if (subject?.role === 'admin' && !subject?.systemRoleKey) {
    return {
      allowed: true,
      model: 'ADMIN_OVERRIDE',
      reason: 'مدير النظام يتمتع بكافة الصلاحيات (Super Admin)',
      breach: false,
    };
  }

  // 1. فحص Rule-BAC (القواعد الحاكمة الصارمة أولاً لمنع الخروقات والتجاوزات)
  const ruleResult = evaluateRuleBAC(subject, resource, action, environment, customRules);
  if (!ruleResult.allowed) {
    return {
      allowed: false,
      model: 'RULE_BAC',
      ruleId: ruleResult.ruleId,
      breach: ruleResult.breach,
      requiresRollback: ruleResult.requiresRollback,
      reason: ruleResult.reason,
    };
  }

  // 2. فحص MAC (التحكم الإجباري ومستويات التصنيف الأمني)
  const macResult = evaluateMAC(subject, resource, action);
  if (!macResult.allowed) {
    return {
      allowed: false,
      model: 'MAC',
      breach: macResult.breach,
      requiresRollback: true,
      reason: macResult.reason,
    };
  }

  // 3. فحص ABAC (السمات والسياق: الورديات، القطاع، الطوارئ)
  const abacResult = evaluateABAC(subject, resource, action, environment);
  if (!abacResult.allowed) {
    return {
      allowed: false,
      model: 'ABAC',
      breach: false,
      requiresRollback: false,
      reason: abacResult.reason,
    };
  }

  // 4. فحص DAC (التحكم التقديري في حال كان المورد مملوكاً لمستخدم محدد)
  if (resource?.ownerId || resource?.createdBy) {
    const dacResult = evaluateDAC(subject, resource, action);
    if (!dacResult.allowed) {
      return {
        allowed: false,
        model: 'DAC',
        breach: false,
        requiresRollback: false,
        reason: dacResult.reason,
      };
    }
  }

  return {
    allowed: true,
    model: 'UNIFIED_PASS',
    reason: 'تم اجتياز كافة اختبارات DAC / MAC / ABAC / Rule-BAC بنجاح',
    breach: false,
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MAC_LEVELS,
    DEFAULT_ROLE_CLEARANCE,
    evaluateDAC,
    evaluateMAC,
    evaluateABAC,
    evaluateRuleBAC,
    evaluateAccessControl,
  };
}
