const customersRepo = require('../repositories/customers.repository');
const { logError } = require('./logger.service');
const salesRepo = require('../repositories/sales.repository');
const shiftsRepo = require('../repositories/shifts.repository');
const { requireAdmin, requireAuth, getCurrentSession } = require('./auth.service');
const crmAdvancedRepo = require('../repositories/crmAdvanced.repository');
const eventBus = require('./eventBus.service');
require('../listeners/customers.listener');

function addCustomer({
  name, phone, email, initialDebt, debtNotes, dueDate, company_id, lead_source,
  email_consent, sms_consent, whatsapp_consent
}) {
  const session = requireAuth();
  if (!name || !name.trim()) throw new Error('اسم العميل مطلوب');
  const companyId = company_id == null || company_id === '' ? null : Number(company_id);
  if (companyId != null && (!Number.isInteger(companyId) || companyId < 1)) {
    throw new Error('الشركة المرتبطة غير صحيحة');
  }
  const id = customersRepo.create({
    name: name.trim(),
    phone,
    email,
    companyId,
    leadSource: lead_source,
    emailConsent: email_consent === true,
    smsConsent: sms_consent === true,
    whatsappConsent: whatsapp_consent === true,
  });
  crmAdvancedRepo.recordAudit('customer', id, 'created', {
    company_id: companyId,
    lead_source: lead_source || null,
  }, session?.id);
  
  const debtAmount = Number(initialDebt);
  if (debtAmount && debtAmount > 0) {
    try {
      addManualDebt({
        customerId: id,
        amount: debtAmount,
        notes: debtNotes || 'رصيد افتتاحي / مديونية سابقة',
        dueDate: dueDate || null,
      });
    } catch (err) {
      logError('Failed to add initial debt for customer:', err);
    }
  }

  // إطلاق حدث حفظ العميل لتشغيل المزامنة السحابية في الخلفية تلقائياً
  try {
    eventBus.emit('customer:saved', { id });
  } catch {}

  return { id };
}

function addManualDebt({ customerId, amount, notes, dueDate }) {
  requireAdmin();
  if (!customerId) throw new Error('العميل مطلوب');
  if (!amount || amount <= 0) throw new Error('مبلغ المديونية غير صحيح');

  const session = getCurrentSession();
  const activeShift = shiftsRepo.getCurrentOpenShift(session?.id);

  const saleId = salesRepo.createSale({
    shiftId: activeShift ? activeShift.id : null,
    customerId,
    customerName: notes || 'مديونية سابقة / يدوية', 
    customerPhone: null,
    userId: session ? session.id : null,
    totalAmount: amount,
    discount: 0,
    paymentMethod: 'credit',
    dueDate: dueDate || null
  });

  return { success: true, saleId };
}

function recordCustomerPayment({ customerId, amount, paymentMethod = 'cash', notes }) {
  const session = requireAuth();
  const parsedCustomerId = Number(customerId);
  if (!Number.isSafeInteger(parsedCustomerId) || parsedCustomerId <= 0) {
    throw new Error('معرف العميل غير صالح');
  }

  const activeShift = shiftsRepo.getCurrentOpenShift(session?.id);
  if (paymentMethod === 'cash' && !activeShift) {
    throw new Error('لا يمكن تسجيل سداد نقدي لعدم وجود وردية مفتوحة. يرجى فتح وردية أولاً');
  }

  const customer = customersRepo.getById(parsedCustomerId);
  if (!customer) throw new Error('العميل غير موجود');

  const paymentAmount = Number(amount);
  if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
    throw new Error('مبلغ السداد يجب أن يكون أكبر من الصفر');
  }
  const balance = customersRepo.getBalance(parsedCustomerId) || 0;
  if (paymentAmount > balance) {
    throw new Error('مبلغ السداد لا يمكن أن يتجاوز مديونية العميل');
  }

  const paymentId = customersRepo.createPayment({
    customerId: parsedCustomerId,
    amount: Math.round(paymentAmount * 100) / 100,
    paymentMethod,
    notes,
    userId: session.id,
    shiftId: activeShift ? activeShift.id : null,
  });
  return { paymentId, remainingBalance: Math.round((balance - paymentAmount) * 100) / 100 };
}

function getCustomerLedger(customerId) {
  const session = requireAuth();
  const parsedCustomerId = Number(customerId);
  if (!Number.isSafeInteger(parsedCustomerId) || parsedCustomerId <= 0) {
    throw new Error('معرف العميل غير صالح');
  }
  const customer = customersRepo.getById(parsedCustomerId);
  if (!customer) throw new Error('العميل غير موجود');
  const balance = customersRepo.getBalance(parsedCustomerId) || 0;
  let sales = customersRepo.getCreditSales(parsedCustomerId);
  if (session?.role !== 'admin' && session?.branchId != null) {
    sales = sales.filter((row) => row.branch_id == null || Number(row.branch_id) === Number(session.branchId));
  }
  return {
    customer,
    balance,
    payments: customersRepo.getPayments(parsedCustomerId),
    sales,
  };
}

function getCustomerRecentSales(customerId, limit = 10) {
  const session = requireAuth();
  const parsedCustomerId = Number(customerId);
  if (!Number.isSafeInteger(parsedCustomerId) || parsedCustomerId <= 0) {
    throw new Error('معرف العميل غير صالح');
  }
  const customer = customersRepo.getById(parsedCustomerId);
  if (!customer) throw new Error('العميل غير موجود');
  const count = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 500) : 10;
  const rows = customersRepo.getRecentSales(parsedCustomerId, count);
  if (session?.role !== 'admin' && session?.branchId != null) {
    return rows.filter((row) => row.branch_id == null || Number(row.branch_id) === Number(session.branchId));
  }
  return rows;
}

function getAllCustomersWithStats() {
  requireAuth();
  const customers = customersRepo.getAll();
  const statsRows = salesRepo.getStatsByCustomer();
  const statsMap = Object.fromEntries(statsRows.map((r) => [r.customer_id, r]));
  const balanceRows = typeof customersRepo.getBalances === 'function' ? customersRepo.getBalances() : [];
  const balancesMap = Object.fromEntries(balanceRows.map((r) => [r.id, r.balance]));

  return customers.map((c) => ({
    ...c,
    totalSpent: statsMap[c.id]?.totalSpent || 0,
    invoiceCount: statsMap[c.id]?.invoiceCount || 0,
    debt: balancesMap[c.id] || 0,
  }));
}

module.exports = { addCustomer, addManualDebt, recordCustomerPayment, getCustomerLedger, getCustomerRecentSales, getAllCustomersWithStats };