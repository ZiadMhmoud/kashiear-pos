const { logWarn } = require('./logger.service');
const { db } = require('../database/db');
const { transactionOf } = require('../database/transaction');
const returnsRepo = require('../repositories/returns.repository');
const salesRepo = require('../repositories/sales.repository');
const variantsRepo = require('../repositories/productVariants.repository');
const shiftsRepo = require('../repositories/shifts.repository');
const NotificationsService = require('./notifications.service');
const { requireAuth, getCurrentSession } = require('./auth.service');
const inventoryRepo = require('../repositories/inventory.repository');
const groceryRepo = require('../repositories/grocery.repository');
const recipesRepo = require('../repositories/recipes.repository');
const SettingsRepository = require('../repositories/settings.repository');
const { localIso, parseLocalIso } = require('../utils/localDate');

// The shop's return window (days after the sale). 0 or empty = no limit. Sale times are stored in UTC.
function getReturnPolicy(sale, now = new Date()) {
  const windowDays = Math.max(0, Math.trunc(Number(SettingsRepository.get('return_window_days')) || 0));
  const soldAt = sale?.created_at ? new Date(String(sale.created_at).replace(' ', 'T') + 'Z') : null;
  if (!soldAt || Number.isNaN(soldAt.getTime())) return { windowDays, ageDays: null, outside: false };
  const ageDays = Math.round((parseLocalIso(localIso(now)) - parseLocalIso(localIso(soldAt))) / 86400000);
  return { windowDays, ageDays, outside: windowDays > 0 && ageDays > windowDays };
}

// نجيب فاتورة معينة برقمها عشان الكاشير يقدر يبحث عنها
function findSale(saleId) {
  const session = requireAuth();
  const parsedSaleId = Number(saleId);
  if (!Number.isSafeInteger(parsedSaleId) || parsedSaleId <= 0) throw new Error('يرجى إدخال رقم فاتورة صحيح');

  const sale = salesRepo.getById(parsedSaleId);
  if (!sale) throw new Error('لم يتم العثور على فاتورة بهذا الرقم');
  if (
    session?.role !== 'admin'
    && session?.branchId != null
    && sale.branch_id != null
    && Number(sale.branch_id) !== Number(session.branchId)
  ) {
    throw new Error('غير مصرح بعرض فاتورة تخص فرعاً آخر');
  }

  // نضيف الكمية المرتجعة سابقًا لكل صنف، عشان الواجهة تعرف الحد الأقصى المسموح بإرجاعه
  const itemsWithReturns = sale.items.map((item) => ({
    ...item,
    alreadyReturned: returnsRepo.getReturnedQuantity(parsedSaleId, item.variant_id || item.variantId),
  }));

  return { ...sale, items: itemsWithReturns, returnPolicy: getReturnPolicy(sale) };
}

function processReturn({
  saleId,
  variantId,
  quantity,
  reason,
  mode,
  exchangeVariantId,
  exchangePaymentMethod = 'cash',
}) {
  const session = getCurrentSession();
  if (!session) throw new Error('يجب تسجيل الدخول أولاً');

  const activeShift = shiftsRepo.getCurrentOpenShift(session?.id);
  if (!activeShift) {
    throw new Error('لا يمكن إتمام عملية المرتجع أو الاستبدال لعدم وجود وردية مفتوحة. يرجى فتح وردية أولاً');
  }

  const parsedSaleId = Number(saleId);
  const parsedVariantId = Number(variantId);
  const parsedQty = Number(quantity);

  if (isNaN(parsedQty) || parsedQty <= 0) throw new Error('الكمية المرتجعة غير صحيحة');
  if (!parsedVariantId) throw new Error('لم يتم تحديد الصنف المراد إرجاعه');
  if (mode === 'exchange' && !['cash', 'card', 'bank_transfer'].includes(exchangePaymentMethod)) {
    throw new Error('وسيلة تسوية فرق الاستبدال غير صالحة');
  }

  const sale = salesRepo.getById(parsedSaleId);
  if (!sale) throw new Error('الفاتورة غير موجودة');
  if (session.role !== 'admin') {
    if (
      session.branchId != null
      && sale.branch_id != null
      && Number(sale.branch_id) !== Number(session.branchId)
    ) {
      throw new Error('لا يمكن تنفيذ مرتجع لفاتورة تخص فرعاً آخر');
    }
    if (
      activeShift.warehouse_id != null
      && sale.warehouse_id != null
      && Number(sale.warehouse_id) !== Number(activeShift.warehouse_id)
    ) {
      throw new Error('لا يمكن تنفيذ مرتجع لفاتورة من مخزن آخر');
    }
  }
  const policy = getReturnPolicy(sale);
  if (policy.outside && session.role !== 'admin') {
    throw new Error(`مدة المرتجع (${policy.windowDays} يوم) انتهت، الفاتورة عمرها ${policy.ageDays} يوم. المرتجع بعد المدة بيتم من المدير`);
  }

  // نتأكد إن الصنف ده فعلاً جزء من الفاتورة دي
  const rawItem = salesRepo.getSaleItem(parsedSaleId, parsedVariantId);
  if (!rawItem) throw new Error('هذا الصنف غير موجود في الفاتورة المحددة');

  const alreadyReturned = returnsRepo.getReturnedQuantity(parsedSaleId, parsedVariantId);
  if (alreadyReturned + parsedQty > rawItem.quantity) {
    throw new Error(`لا يمكن إرجاع أكثر من الكمية المباعة (المتاح للإرجاع: ${rawItem.quantity - alreadyReturned})`);
  }

  const grossSubtotal = (sale.items || []).reduce(
    (sum, item) => sum + Number(item.unit_price || 0) * Number(item.quantity || 0),
    0
  );
  const invoiceDiscount = Math.min(Math.max(Number(sale.discount || 0), 0), grossSubtotal);
  const grossLineAmount = Number(rawItem.unit_price) * Number(rawItem.quantity);
  const lineDiscount = grossSubtotal > 0 ? invoiceDiscount * grossLineAmount / grossSubtotal : 0;
  const lineNetAmount = Math.round((grossLineAmount - lineDiscount) * 100) / 100;
  const cumulativeReturnedQuantity = alreadyReturned + parsedQty;
  const cumulativeRefundTarget = cumulativeReturnedQuantity >= Number(rawItem.quantity)
    ? lineNetAmount
    : Math.round((lineNetAmount * cumulativeReturnedQuantity / Number(rawItem.quantity)) * 100) / 100;
  const refundedPreviously = returnsRepo.getReturnedRefundAmount(parsedSaleId, parsedVariantId);
  const refundAmount = Math.max(
    Math.round((cumulativeRefundTarget - refundedPreviously) * 100) / 100,
    0
  );
  const warehouseId = sale.warehouse_id || inventoryRepo.getDefaultWarehouseId();
  let exchangePriceDifference = 0;
  let recordedExchangePaymentMethod = null;

  const runTransaction = transactionOf(db).wrap(() => {
    // 1. إرجاع الكمية للمخزون (الصنف المرتجع). A recipe item was cooked from its
    // ingredients; neither the dish nor the used ingredients go back on the shelf.
    const madeFromRecipe = recipesRepo.hasRecipe(parsedVariantId);
    if (!madeFromRecipe) {
      // A returned carton puts the whole carton's pieces back, not one.
      const baseQty = Math.round(parsedQty * (Number(rawItem.stock_factor) || 1) * 1000) / 1000;
      inventoryRepo.applyStockChange({
        warehouseId,
        variantId: parsedVariantId,
        delta: baseQty,
        movementType: 'return',
        referenceType: 'return',
        userId: session.id,
        notes: `مرتجع من فاتورة بيع #${parsedSaleId}`,
      });
      // إعادة تعبئة التشغيلة / الدفعة إذا كانت السلعة خاضعة للتشغيلات والصلاحيات
      try {
        groceryRepo.restockBatchQuantity(parsedVariantId, baseQty);
      } catch (err) {
        logWarn('تنبيه: تعذر إعادة تعبئة تشغيلة المرتجع:', err.message);
      }
    }

    let exchangeInfo = null;

    // 2. لو استبدال، نخصم من مخزون الصنف الجديد بنفس الكمية المستبدلة
    if (mode === 'exchange' && exchangeVariantId) {
      const parsedExchangeVariantId = Number(exchangeVariantId);
      const newVariant = variantsRepo.getById(parsedExchangeVariantId);
      if (!newVariant) throw new Error('الصنف البديل غير موجود');
      const available = inventoryRepo.getStockQuantity(warehouseId, parsedExchangeVariantId);
      if (available < parsedQty) {
        throw new Error(`الصنف البديل غير متوفر بالكمية المطلوبة بالمخزون (المتاح: ${available}، والمطلوب: ${parsedQty})`);
      }

      inventoryRepo.applyStockChange({
        warehouseId,
        variantId: parsedExchangeVariantId,
        delta: -parsedQty,
        movementType: 'sale',
        referenceType: 'return_exchange',
        userId: session.id,
        notes: `صنف بديل لمرتجع فاتورة بيع #${parsedSaleId}`,
      });
      // خصم التشغيلة بنظام FIFO للصنف البديل
      try {
        groceryRepo.deductFifoBatchQuantity(parsedExchangeVariantId, parsedQty);
      } catch (err) {
        logWarn('تنبيه: تعذر خصم تشغيلة الصنف البديل:', err.message);
      }
      const totalPriceDifference = Number(newVariant.selling_price) * parsedQty - refundAmount;
      exchangePriceDifference = Math.round(totalPriceDifference * 100) / 100;
      recordedExchangePaymentMethod = exchangePriceDifference === 0 ? null : exchangePaymentMethod;
      exchangeInfo = {
        variantId: parsedExchangeVariantId,
        quantity: parsedQty,
        unitPriceDifference: exchangePriceDifference / parsedQty,
        priceDifference: exchangePriceDifference,
      };
    }

    // 3. تسجيل عملية الإرجاع
    const returnId = returnsRepo.create({
      saleId: parsedSaleId,
      variantId: parsedVariantId,
      quantity: parsedQty,
      reason,
      refundAmount,
      exchangeVariantId: mode === 'exchange' && exchangeVariantId ? Number(exchangeVariantId) : null,
      exchangePriceDifference,
      exchangePaymentMethod: recordedExchangePaymentMethod,
      userId: session.id,
      shiftId: activeShift.id,
    });

    // The points that sale earned are taken back in proportion to the money returned.
    // Points never block a refund: if they cannot be adjusted the money still goes back.
    try {
      require('./loyalty.service').reverseForReturn(parsedSaleId, refundAmount);
    } catch (loyaltyError) {
      logWarn('تعذر عكس نقاط الولاء للمرتجع:', loyaltyError.message);
    }

    return { returnId, exchangeInfo };
  });

  const result = runTransaction();
  const productsCache = require('./products.cache');
  productsCache.refreshStockFromDatabase();

  // إشعار الخصم (أو إيصال الاسترداد): بيتسجل في طابور المصلحة بعد ما المرتجع
  // يتحفظ. ما يرميش للخارج — عطل المنظومة أو النت ما ينفعش يوقف المرتجع.
  require('./einvoice').enqueueReturn(result.returnId);

  try {
    const isExchange = mode === 'exchange' && exchangeVariantId;
    NotificationsService.notify({
      type: isExchange ? 'sale_exchange' : 'sale_return',
      title: isExchange ? '🔄 استبدال صنف في فاتورة' : '↩️ مرتجع فاتورة بيع',
      message: `قام ${session.username} بتسجيل ${isExchange ? 'استبدال' : 'استرجاع'} في الفاتورة #${parsedSaleId} بقيمة ${refundAmount.toFixed(2)} ج.م (السبب: ${reason || 'بدون سبب'})`,
      linkPage: 'returns',
    });

    require('./audit.service').logAction({
      actionType: 'return_processed',
      title: isExchange ? `استبدال صنف في فاتورة #${parsedSaleId}` : `إرجاع صنف من فاتورة #${parsedSaleId}`,
      details: `${isExchange ? 'استبدال' : 'إرجاع'} صنف بكمية ${parsedQty} بقيمة استرداد ${refundAmount.toFixed(2)} ج.م - السبب: ${reason || 'غير محدد'}`,
      amount: refundAmount,
      shiftId: activeShift ? activeShift.id : null,
      userId: session.id,
      username: session.username,
      severity: 'warning',
    });
  } catch {
    // Ignore notification/audit failures during return processing
  }

  try {
    const eventBus = require('./eventBus.service');
    eventBus.emit('return:created', {
      returnId: result.returnId,
      saleId: parsedSaleId,
      refundAmount,
    });
  } catch {}

  return { ...result, refundAmount };
}

function getRecentReturns() {
  requireAuth();
  return returnsRepo.getRecent(15);
}

module.exports = { findSale, processReturn, getRecentReturns, getReturnPolicy };