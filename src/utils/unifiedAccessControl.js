/**
 * Frontend Unified Access Control Client & Hooks
 * واجهة التحكم بالوصول الموحدة للواجهة الأمامية (DAC, MAC, ABAC, Rule-BAC)
 * تدعم كافة القطاعات: ورش السيارات، الجيم، المطاعم، التجزئة، البقالة، المحاماة، الصالونات، CRM
 */

export const MAC_LEVELS = {
  PUBLIC: 1,
  INTERNAL: 2,
  CONFIDENTIAL: 3,
  RESTRICTED: 4,
};

export const DEFAULT_ROLE_CLEARANCE = {
  admin: MAC_LEVELS.RESTRICTED,
  manager: MAC_LEVELS.CONFIDENTIAL,
  lawyer: MAC_LEVELS.CONFIDENTIAL,
  senior_partner: MAC_LEVELS.CONFIDENTIAL,
  engineer: MAC_LEVELS.CONFIDENTIAL,
  workshop_engineer: MAC_LEVELS.CONFIDENTIAL,
  accountant: MAC_LEVELS.CONFIDENTIAL,
  shift_supervisor: MAC_LEVELS.CONFIDENTIAL,
  inventory_manager: MAC_LEVELS.CONFIDENTIAL,
  crm_supervisor: MAC_LEVELS.CONFIDENTIAL,
  cashier: MAC_LEVELS.INTERNAL,
  receptionist: MAC_LEVELS.INTERNAL,
  mechanic: MAC_LEVELS.INTERNAL,
  parts_keeper: MAC_LEVELS.INTERNAL,
  stock_clerk: MAC_LEVELS.INTERNAL,
  sales_rep: MAC_LEVELS.INTERNAL,
  sales_agent: MAC_LEVELS.INTERNAL,
  stylist: MAC_LEVELS.INTERNAL,
  barber: MAC_LEVELS.INTERNAL,
  coach: MAC_LEVELS.INTERNAL,
  trainer: MAC_LEVELS.INTERNAL,
  chef: MAC_LEVELS.INTERNAL,
  waiter: MAC_LEVELS.INTERNAL,
  legal_assistant: MAC_LEVELS.INTERNAL,
  guest: MAC_LEVELS.PUBLIC,
};

// DAC Check (Discretionary Access Control)
export function checkDAC(user, resource, action = 'read') {
  if (!user || !resource) return { allowed: false, reason: 'المستخدم أو المورد مفقود' };
  if (user.role === 'admin' && !user.systemRoleKey) return { allowed: true, reason: 'مدير النظام' };

  const uid = String(user.id);
  if (resource.ownerId && String(resource.ownerId) === uid) {
    return { allowed: true, reason: 'مالك السجل المباشر (DAC Owner)' };
  }
  if (resource.createdBy && String(resource.createdBy) === uid) {
    return { allowed: true, reason: 'منشئ السجل' };
  }

  const acl = resource.acl || resource.delegatedUsers || [];
  const hasAcl = acl.some((entry) => {
    if (typeof entry === 'string' || typeof entry === 'number') return String(entry) === uid;
    return String(entry.userId) === uid;
  });

  if (hasAcl) return { allowed: true, reason: 'مفوض تقديرياً' };
  return { allowed: false, reason: 'ليس مالك السجل ولا يملك تفويضاً تقديرياً' };
}

// MAC Check (Mandatory Access Control)
export function checkMAC(user, resourceClassification = MAC_LEVELS.INTERNAL) {
  const clearance = user?.clearanceLevel || DEFAULT_ROLE_CLEARANCE[user?.role] || MAC_LEVELS.PUBLIC;
  if (clearance < resourceClassification) {
    return {
      allowed: false,
      breach: true,
      reason: `المستوى الأمني الإجباري (${resourceClassification}) أعلى من تصريح المستخدم (${clearance})`,
    };
  }
  return { allowed: true, reason: 'اجتياز التصنيف الإجباري MAC' };
}

// ABAC Check (Attribute-Based Access Control)
export function checkABAC(user, resource, action, environment = {}) {
  if (user?.role === 'admin' && !user?.systemRoleKey) return { allowed: true };

  const role = user?.role || 'cashier';
  const sector = environment.sector || resource?.sector || user?.sector || 'general';
  const isShiftActive = Boolean(environment.hasActiveShift);

  // قطاع الجيم
  if (sector === 'subscriptions_gym') {
    if (action === 'gate_pass' && (resource?.isFrozen || resource?.isExpired)) {
      return { allowed: false, reason: 'الاشتراك مجمد أو منتهي ولا يسمح بعبور البوابة' };
    }
  }

  // قطاع المطاعم
  if (sector === 'cafe_restaurant') {
    if (role === 'waiter' && action === 'void_item' && resource?.isCooking) {
      return { allowed: false, reason: 'الوجبة قيد التجهيز في المطبخ وتتطلب إذن مشرف' };
    }
  }

  // قطاع الورش
  if (sector === 'auto_workshop') {
    if ((role === 'mechanic' || role === 'technician') && action === 'deliver_vehicle' && !resource?.isPaid) {
      return { allowed: false, reason: 'تسليم السيارة يتطلب تسوية الحسابات أولاً' };
    }
  }

  // قطاع المحاماة
  if (sector === 'law_firm') {
    if (role === 'legal_assistant' && (action === 'delete_document' || action === 'view_settlement')) {
      return { allowed: false, reason: 'المستندات القانونية ومبالغ الصلح تتطلب المحامي الموكل' };
    }
  }

  // قطاع البقالة والتجزئة
  if ((sector === 'grocery' || sector === 'retail') && action === 'sell_batch' && resource?.isExpired) {
    return { allowed: false, reason: 'الصنف منتهي الصلاحية' };
  }

  // الكاشير المالي في أي قطاع
  if (role === 'cashier' && (action === 'refund' || action === 'create_invoice' || action === 'sale') && !isShiftActive) {
    return { allowed: false, reason: 'يلزم وجود وردية مفتوحة للقيام بالمعاملات المالية' };
  }

  return { allowed: true };
}

// Rule-BAC Check (Rule-Based Access Control)
export function checkRuleBAC(user, resource, action, environment = {}) {
  // حظر العبث بشاشات الإدارة والرواتب
  if (user?.role !== 'admin' && (resource?.type === 'admin_settings' || resource?.type === 'salaries' || resource?.type === 'roles_permissions')) {
    return {
      allowed: false,
      breach: true,
      requiresRollback: true,
      reason: 'محاولة عبث بالإعدادات الإدارية الصارمة أو الرواتب',
    };
  }

  // سقف استرداد الكاشير
  if (action === 'refund' && user?.role === 'cashier') {
    const amount = Number(resource?.amount || 0);
    if (amount > 1000 && !resource?.managerApproved) {
      return {
        allowed: false,
        breach: false,
        requiresRollback: true,
        reason: `المبلغ (${amount} ج.م) يتجاوز سقف الاسترداد المسموح للكاشير بدون إذن المدير`,
      };
    }
  }

  // ورش سيارات: إنهاء بدون فحص
  if (action === 'close_work_order' && (!resource?.isInspected || !resource?.isSettled)) {
    return {
      allowed: false,
      breach: false,
      requiresRollback: true,
      reason: 'لا يمكن تسليم السيارة وإغلاق الأمر قبل الفحص والسداد',
    };
  }

  // مطاعم: إلغاء بعد الإرسال للمطبخ
  if (action === 'void_kitchen_order' && resource?.isSentToKitchen && user?.role !== 'manager' && user?.role !== 'admin') {
    return {
      allowed: false,
      breach: true,
      requiresRollback: true,
      reason: 'إلغاء الطلب بعد دخوله المطبخ يتطلب اعتماد المدير',
    };
  }

  return { allowed: true };
}

// Complete Unified Check
export function checkUnifiedAccessControl({ user, resource, action = 'read', environment = {} }) {
  if (user?.role === 'admin' && !user?.systemRoleKey) {
    return { allowed: true, model: 'ADMIN_SUPER', reason: 'مدير النظام العام' };
  }

  // 1. Rule-BAC
  const ruleRes = checkRuleBAC(user, resource, action, environment);
  if (!ruleRes.allowed) {
    return { allowed: false, model: 'Rule-BAC', ...ruleRes };
  }

  // 2. MAC
  if (resource?.classification) {
    const macRes = checkMAC(user, resource.classification);
    if (!macRes.allowed) {
      return { allowed: false, model: 'MAC', ...macRes };
    }
  }

  // 3. ABAC
  const abacRes = checkABAC(user, resource, action, environment);
  if (!abacRes.allowed) {
    return { allowed: false, model: 'ABAC', ...abacRes };
  }

  // 4. DAC
  if (resource?.ownerId || resource?.createdBy) {
    const dacRes = checkDAC(user, resource, action);
    if (!dacRes.allowed) {
      return { allowed: false, model: 'DAC', ...dacRes };
    }
  }

  return { allowed: true, model: 'UNIFIED_PASS', reason: 'اجتياز تدقيق الصلاحيات الرباعي بنجاح' };
}
