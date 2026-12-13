const { localTimestamp, addDaysIso } = require('../utils/localDate');
const LegalIntelligenceEngine = require('./intelligence/LegalIntelligenceEngine');
const casesRepo = require('../repositories/cases.repository');
const caseDocumentsService = require('./caseDocuments.service');
const caseAccess = require('./caseAccess.service');
const NotificationsService = require('./notifications.service');
const { isCourtId } = require('../validators/courts');
const customersRepo = require('../repositories/customers.repository');
const legalClientInteractionsRepo = require('../repositories/legalClientInteractions.repository');

/**
 * Legal Cases Service
 * خدمة منطق الأعمال لقطاع مكاتب المحاماة
 */

// ==========================================
// 1. القضايا
// ==========================================

function getAllCases(filters) {
  const scopedFilters = { ...(filters || {}) };
  const visibleTo = caseAccess.visibility();
  if (visibleTo) scopedFilters.visible_to = visibleTo;
  else delete scopedFilters.visible_to;
  return casesRepo.getAllCases(scopedFilters);
}

function getCaseLawyers() {
  return casesRepo.getCaseLawyers();
}

function getCaseById(id) {
  if (!id) throw new Error('معرف القضية مطلوب');
  caseAccess.assertCaseAccess(id);
  const legalCase = casesRepo.getCaseById(id);
  if (!legalCase) throw new Error('ملف القضية غير موجود');
  return legalCase;
}

function createCase(data) {
  const visibility = caseAccess.visibility();
  if (!data.case_number?.trim()) {
    throw new Error('رقم القضية مطلوب');
  }
  if (!data.court_name?.trim()) {
    throw new Error('اسم المحكمة مطلوب');
  }
  if (!data.client_id) {
    throw new Error('الموكّل مطلوب');
  }
  if (!data.opponent_name?.trim()) {
    throw new Error('اسم الخصم مطلوب');
  }
  if (!data.subject?.trim()) {
    throw new Error('موضوع القضية مطلوب');
  }
  if (data.court_id && !isCourtId(data.court_id)) {
    throw new Error('معرّف المحكمة غير صالح');
  }
  if (data.paid_amount != null && (!Number.isFinite(Number(data.paid_amount)) || Number(data.paid_amount) < 0)) {
    throw new Error('المبلغ المسدد مقدمًا غير صالح');
  }
  const contractAmount = Number(data.contract_amount || 0);
  if (!Number.isFinite(contractAmount) || contractAmount < 0) {
    throw new Error('إجمالي أتعاب العقد غير صالح');
  }
  if (contractAmount > 0 && Number(data.paid_amount || 0) > contractAmount) {
    throw new Error('الدفعة المقدمة أكبر من إجمالي أتعاب العقد');
  }

  assertNoConflict(data);
  return casesRepo.createCase(visibility ? { ...data, assigned_lawyer_id: visibility.userId } : data);
}

// Opening a file against a current or former client (or for someone the office is already against) needs a conscious yes.
function checkConflicts(data = {}) {
  return casesRepo.findConflicts({
    client_id: data.client_id,
    opponent_name: data.opponent_name,
    exclude_case_id: data.exclude_case_id || null,
  });
}

function assertNoConflict(data, excludeCaseId = null) {
  if (data.conflict_acknowledged === true) return;
  const conflicts = checkConflicts({ ...data, exclude_case_id: excludeCaseId });
  if (conflicts.length > 0) {
    throw new Error(`تضارب مصالح: ${casesRepo.describeConflicts(conflicts)}. راجع المحامي المسؤول ثم أكّد المتابعة.`);
  }
}

function updateCase(id, data) {
  if (!id) throw new Error('معرف القضية مطلوب');
  caseAccess.assertCaseAccess(id);
  if (Object.hasOwn(data, 'paid_amount')) {
    throw new Error('يتم تعديل المسدد من الأتعاب عبر سجل الحركات المالية');
  }
  if (Object.hasOwn(data, 'contract_amount')
    && (!Number.isFinite(Number(data.contract_amount || 0)) || Number(data.contract_amount || 0) < 0)) {
    throw new Error('إجمالي أتعاب العقد غير صالح');
  }
  if (Object.hasOwn(data, 'case_number') && !data.case_number?.trim()) {
    throw new Error('رقم القضية مطلوب');
  }
  if (Object.hasOwn(data, 'court_name') && !data.court_name?.trim()) {
    throw new Error('اسم المحكمة مطلوب');
  }
  if (Object.hasOwn(data, 'client_id') && !data.client_id) {
    throw new Error('الموكّل مطلوب');
  }
  if (Object.hasOwn(data, 'opponent_name') && !data.opponent_name?.trim()) {
    throw new Error('اسم الخصم مطلوب');
  }
  if (Object.hasOwn(data, 'subject') && !data.subject?.trim()) {
    throw new Error('موضوع القضية مطلوب');
  }
  if (Object.hasOwn(data, 'court_id') && data.court_id && !isCourtId(data.court_id)) {
    throw new Error('معرّف المحكمة غير صالح');
  }
  const current = casesRepo.getCaseById(id);
  if (!current) throw new Error('ملف القضية غير موجود');
  // The edit form sends every field every time: only a change of the parties reopens the conflict question.
  const partiesChanged = (Object.hasOwn(data, 'client_id') && Number(data.client_id) !== Number(current.client_id))
    || (Object.hasOwn(data, 'opponent_name') && String(data.opponent_name).trim() !== String(current.opponent_name).trim());
  if (partiesChanged) {
    assertNoConflict({
      client_id: Object.hasOwn(data, 'client_id') ? data.client_id : current.client_id,
      opponent_name: Object.hasOwn(data, 'opponent_name') ? data.opponent_name : current.opponent_name,
      conflict_acknowledged: data.conflict_acknowledged,
    }, Number(id));
  }
  const { conflict_acknowledged: _ack, ...changes } = data;
  const updated = casesRepo.updateCase(id, changes);
  if (!updated) throw new Error('ملف القضية غير موجود');
  return updated;
}

function deleteCase(id) {
  if (!id) throw new Error('معرف القضية مطلوب');
  caseAccess.assertCaseAccess(id);
  return casesRepo.deleteCase(id);
}

function getCaseStatusCounts(filters) {
  const scopedFilters = { ...(filters || {}) };
  const visibleTo = caseAccess.visibility();
  if (visibleTo) scopedFilters.visible_to = visibleTo;
  else delete scopedFilters.visible_to;
  return casesRepo.getCaseStatusCounts(scopedFilters);
}

function getCasesSummaryStats() {
  return casesRepo.getCasesSummaryStats(caseAccess.visibility());
}

function getCasesByClientId(clientId) {
  if (!Number.isSafeInteger(Number(clientId)) || Number(clientId) <= 0) {
    throw new Error('معرف الموكل غير صالح');
  }
  const rows = casesRepo.getCasesByClientId(Number(clientId));
  const allowed = caseAccess.allowedCaseIds();
  return allowed ? rows.filter((row) => allowed.has(row.id)) : rows;
}

function getLegalClientInteractions(customerId) {
  if (!Number.isSafeInteger(Number(customerId)) || Number(customerId) <= 0) {
    throw new Error('معرف الموكل غير صالح');
  }
  if (!customersRepo.getById(Number(customerId))) throw new Error('الموكل غير موجود');
  return legalClientInteractionsRepo.getByCustomerId(Number(customerId));
}

function addLegalClientInteraction(data, userSession = {}) {
  const customerId = Number(data?.customer_id);
  if (!Number.isSafeInteger(customerId) || customerId <= 0) {
    throw new Error('معرف الموكل غير صالح');
  }
  if (!customersRepo.getById(customerId)) throw new Error('الموكل غير موجود');
  if (!['call', 'message', 'note', 'complaint'].includes(data.type)) {
    throw new Error('نوع التواصل غير صحيح');
  }
  if (typeof data.subject !== 'string' || !data.subject.trim()) {
    throw new Error('موضوع التواصل مطلوب');
  }
  if (data.follow_up_date && !isValidDate(data.follow_up_date)) {
    throw new Error('تاريخ المتابعة غير صالح');
  }

  legalClientInteractionsRepo.create({
    customer_id: customerId,
    created_by: userSession?.id || null,
    type: data.type,
    subject: data.subject.trim(),
    details: typeof data.details === 'string' ? data.details.trim() || null : null,
    follow_up_date: data.follow_up_date || null,
  });
  return legalClientInteractionsRepo.getByCustomerId(customerId);
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00`);
  return !Number.isNaN(date.getTime())
    && [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')]
      .join('-') === value;
}

function validatePowerOfAttorney(data) {
  if (Object.hasOwn(data, 'number') && !data.number?.trim()) {
    throw new Error('رقم التوكيل مطلوب');
  }
  if (Object.hasOwn(data, 'scope') && !data.scope?.trim()) {
    throw new Error('نطاق التوكيل مطلوب');
  }
  if (Object.hasOwn(data, 'issued_at') && !isValidDate(data.issued_at)) {
    throw new Error('تاريخ إصدار التوكيل غير صالح');
  }
  if (Object.hasOwn(data, 'expires_at') && data.expires_at && !isValidDate(data.expires_at)) {
    throw new Error('تاريخ انتهاء التوكيل غير صالح');
  }
  if (data.issued_at && data.expires_at && data.expires_at < data.issued_at) {
    throw new Error('تاريخ انتهاء التوكيل يجب أن يكون بعد تاريخ إصداره');
  }
}

function getCustomerPowerOfAttorneys(customerId) {
  if (!Number.isSafeInteger(Number(customerId)) || Number(customerId) <= 0) {
    throw new Error('معرف الموكل غير صالح');
  }
  if (!customersRepo.getById(Number(customerId))) throw new Error('الموكل غير موجود');
  return customersRepo.getPowerOfAttorneys(Number(customerId));
}

const LEGAL_PROFILE_KEYS = [
  'kind', 'national_id', 'profession', 'alt_phone', 'whatsapp_same', 'governorate', 'address',
  'status', 'source', 'owner', 'fee_amount', 'fee_method', 'first_payment',
];

function updateLegalClientProfile(customerId, profile) {
  const id = Number(customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('معرف الموكل غير صالح');
  const existing = customersRepo.getById(id);
  if (!existing) throw new Error('الموكل غير موجود');
  let current = {};
  try { current = JSON.parse(existing.legal_profile || '{}') || {}; } catch { current = {}; }
  const merged = { ...current };
  for (const key of LEGAL_PROFILE_KEYS) {
    if (profile?.[key] === undefined) continue;
    const value = typeof profile[key] === 'string' ? profile[key].trim() : profile[key];
    if (value === '' || value === null) delete merged[key];
    else merged[key] = value;
  }
  if (merged.national_id && !/^\d{14}$/.test(merged.national_id)) {
    throw new Error('الرقم القومي لازم يكون ١٤ رقم');
  }
  for (const key of ['fee_amount', 'first_payment']) {
    if (merged[key] !== undefined && (!Number.isFinite(Number(merged[key])) || Number(merged[key]) < 0)) {
      throw new Error('مبلغ الأتعاب غير صالح');
    }
  }
  customersRepo.updateLegalProfile(id, JSON.stringify(merged));
  return merged;
}

function createCustomerPowerOfAttorney(customerId, data, userId) {
  const normalizedCustomerId = Number(customerId);
  if (!Number.isSafeInteger(normalizedCustomerId) || normalizedCustomerId <= 0) {
    throw new Error('معرف الموكل غير صالح');
  }
  if (!customersRepo.getById(normalizedCustomerId)) throw new Error('الموكل غير موجود');
  const normalized = {
    number: typeof data.number === 'string' ? data.number.trim() : '',
    issued_at: data.issued_at,
    scope: typeof data.scope === 'string' ? data.scope.trim() : '',
    expires_at: data.expires_at || null,
    notes: typeof data.notes === 'string' ? data.notes.trim() || null : null,
  };
  validatePowerOfAttorney(normalized);
  return customersRepo.createPowerOfAttorney({
    ...normalized,
    customer_id: normalizedCustomerId,
    created_by: userId || null,
  });
}

function updateCustomerPowerOfAttorney(id, data) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
    throw new Error('معرف التوكيل غير صالح');
  }
  const existing = customersRepo.getPowerOfAttorneyById(Number(id));
  if (!existing) throw new Error('التوكيل غير موجود');
  const normalized = { ...data };
  if (typeof normalized.number === 'string') normalized.number = normalized.number.trim();
  if (typeof normalized.scope === 'string') normalized.scope = normalized.scope.trim();
  if (typeof normalized.notes === 'string') normalized.notes = normalized.notes.trim() || null;
  validatePowerOfAttorney({
    ...normalized,
    issued_at: normalized.issued_at ?? existing.issued_at,
    expires_at: Object.hasOwn(normalized, 'expires_at') ? normalized.expires_at : existing.expires_at,
  });
  const updated = customersRepo.updatePowerOfAttorney(Number(id), normalized);
  if (!updated) throw new Error('التوكيل غير موجود');
  return updated;
}

function deleteCustomerPowerOfAttorney(id) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
    throw new Error('معرف التوكيل غير صالح');
  }
  const result = customersRepo.deletePowerOfAttorney(Number(id));
  if (!result.changes) throw new Error('التوكيل غير موجود');
  return { success: true };
}

function setLegalClientArchived(customerId, archived) {
  const id = Number(customerId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('معرف الموكل غير صالح');
  if (!customersRepo.getById(id)) throw new Error('الموكل غير موجود');
  if (archived) customersRepo.archive(id);
  else customersRepo.restore(id);
  return { success: true, archived: Boolean(archived) };
}

function getLegalClientsOverview(date, visibleTo = null) {
  const now = new Date();
  const targetDate = date || [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
  if (!isValidDate(targetDate)) {
    throw new Error('تاريخ قائمة الموكلين غير صالح');
  }
  return casesRepo.getLegalClientsOverview(targetDate, visibleTo);
}

function getLawFirmDashboard(date, visibleTo = null) {
  const now = new Date();
  const targetDate = date || [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
  if (typeof targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    throw new Error('تاريخ لوحة المحامي غير صالح');
  }
  const end = new Date(`${targetDate}T00:00:00`);
  const parsedDate = [
    end.getFullYear(),
    String(end.getMonth() + 1).padStart(2, '0'),
    String(end.getDate()).padStart(2, '0'),
  ].join('-');
  if (Number.isNaN(end.getTime()) || parsedDate !== targetDate) {
    throw new Error('تاريخ لوحة المحامي غير صالح');
  }
  end.setDate(end.getDate() + 6);
  const nextWeekEndDate = [
    end.getFullYear(),
    String(end.getMonth() + 1).padStart(2, '0'),
    String(end.getDate()).padStart(2, '0'),
  ].join('-');
  return casesRepo.getLawFirmDashboard(targetDate, nextWeekEndDate, visibleTo);
}

// ==========================================
// 2. الجلسات
// ==========================================

function getSessionsByCaseId(caseId) {
  if (!caseId) throw new Error('معرف القضية مطلوب');
  return casesRepo.getSessionsByCaseId(caseId);
}

function getAllUpcomingSessions(filters) {
  return casesRepo.getAllUpcomingSessions(filters);
}

function getSessionById(id) {
  if (!id) throw new Error('معرف الجلسة مطلوب');
  return casesRepo.getSessionById(id);
}

// A session date is "YYYY-MM-DD" or "YYYY-MM-DD HH:mm" and a real calendar day: anything else breaks the day page and the reminders.
function isSessionDate(value) {
  return isValidDate(String(value).slice(0, 10)) && (String(value).length === 10 || isValidDateTime(String(value)));
}

function createSession(data) {
  if (!data.case_id) {
    throw new Error('معرف القضية مطلوب لتسجيل الجلسة');
  }
  if (!data.session_date) {
    throw new Error('تاريخ الجلسة مطلوب');
  }
  if (!isSessionDate(data.session_date)) throw new Error('تاريخ الجلسة غير صالح');
  if (data.next_session_date && !isSessionDate(data.next_session_date)) throw new Error('تاريخ الجلسة القادمة غير صالح');
  if (!casesRepo.getCaseById(data.case_id)) throw new Error('ملف القضية غير موجود');

  return casesRepo.createSession(data);
}

function updateSession(id, data) {
  if (!id) throw new Error('معرف الجلسة مطلوب');
  if (data?.session_date && !isSessionDate(data.session_date)) throw new Error('تاريخ الجلسة غير صالح');
  if (data?.next_session_date && !isSessionDate(data.next_session_date)) throw new Error('تاريخ الجلسة القادمة غير صالح');
  return casesRepo.updateSession(id, data);
}

const SESSION_OUTCOMES = {
  postponed: { label: 'تأجيل', status: 'postponed', needsNextDate: true },
  not_held: { label: 'لم تنعقد', status: 'postponed', needsNextDate: true },
  verdict_reserved: { label: 'حجز للحكم', status: 'attended', needsNextDate: true },
  pleaded: { label: 'مرافعة تمت', status: 'attended', needsNextDate: false },
  struck: { label: 'شطب', status: 'attended', needsNextDate: false },
  judged: { label: 'صدور حكم', status: 'judged', needsNextDate: false },
};

const SESSION_EXPENSE_TYPES = ['court_fee', 'expert_fee', 'announcement_fee', 'other_expense'];
const VERDICT_RESULTS = ['favorable', 'partial', 'unfavorable'];

function recordSessionOutcome(sessionId, data = {}, userSession = {}) {
  if (!Number.isSafeInteger(Number(sessionId)) || Number(sessionId) <= 0) {
    throw new Error('معرف الجلسة غير صالح');
  }
  const outcome = Object.hasOwn(SESSION_OUTCOMES, data.outcome) ? SESSION_OUTCOMES[data.outcome] : null;
  if (!outcome) throw new Error('نتيجة الجلسة غير صحيحة');

  const nextDate = typeof data.next_session_date === 'string' ? data.next_session_date.trim() : '';
  if (outcome.needsNextDate && !nextDate) {
    throw new Error('تاريخ الجلسة القادمة مطلوب');
  }
  if (nextDate && !isValidDate(nextDate.slice(0, 10))) {
    throw new Error('تاريخ الجلسة القادمة غير صالح');
  }

  const preparation = typeof data.preparation === 'string' ? data.preparation.trim() : '';
  if (preparation && !nextDate) {
    throw new Error('المطلوب تجهيزه يحتاج تاريخ جلسة قادمة');
  }

  // A verdict must say how it went for the client; that feeds the court's win rate.
  const verdictResult = data.outcome === 'judged' ? data.verdict_result : null;
  if (data.outcome === 'judged' && !VERDICT_RESULTS.includes(verdictResult)) {
    throw new Error('حدد نتيجة الحكم بالنسبة للموكل');
  }

  const appealDeadline = data.outcome === 'judged' ? planAppealDeadline(Number(sessionId), data.judgment_kind) : null;

  const summary = typeof data.decision === 'string' ? data.decision.trim() : '';
  const reason = typeof data.next_session_reason === 'string' ? data.next_session_reason.trim() : '';

  const expenses = (Array.isArray(data.expenses) ? data.expenses : [])
    .filter((expense) => Number(expense?.amount) > 0)
    .map((expense) => {
      const type = SESSION_EXPENSE_TYPES.includes(expense.type) ? expense.type : 'other_expense';
      if (!Number.isFinite(Number(expense.amount))) throw new Error('مبلغ المصروف غير صالح');
      return {
        type,
        amount: Number(expense.amount),
        description: typeof expense.description === 'string' ? expense.description.trim() || null : null,
        paid_by_client: expense.paid_by_client ? 1 : 0,
      };
    });

  return casesRepo.recordOutcome(Number(sessionId), {
    status: outcome.status,
    decision: summary ? `${outcome.label} — ${summary}` : outcome.label,
    next_session_date: nextDate || null,
    next_session_reason: reason || null,
    preparation: preparation || null,
    preparation_due_at: preparation ? preparationDueDate(nextDate) : null,
    expenses,
    verdict_result: verdictResult,
    appeal_deadline: appealDeadline,
    user_id: userSession?.id || null,
  });
}

const JUDGMENT_KINDS = { ordinary: 'حكم عادي', summary: 'حكم مستعجل', appellate: 'حكم استئنافي (طعن بالنقض)' };
const legalEngine = new LegalIntelligenceEngine();

/**
 * The appeal period for a judgment: days by case type and judgment kind, counted from the day after the judgment.
 * The deadline stays on the last day itself; when that day is a court weekend or a recorded holiday the next working day is named
 * in the description, never used in place of it.
 */
function planAppealDeadline(sessionId, judgmentKind) {
  const kind = Object.hasOwn(JUDGMENT_KINDS, judgmentKind) ? judgmentKind : 'ordinary';
  const session = casesRepo.getSessionById(sessionId);
  if (!session) return null;
  const legalCase = casesRepo.getCaseById(session.case_id);
  const start = String(session.session_date).slice(0, 10);
  const days = legalEngine.getStatutoryLimitDays(legalCase?.case_type, kind);
  const lastDay = addDaysIso(start, days);
  const extension = legalEngine.findExtension(lastDay);
  const warnDays = days <= 15 ? 3 : 7;
  const reminder = new Date(`${addDaysIso(lastDay, -warnDays)}T09:00:00`);
  return {
    start,
    days,
    title: `ميعاد الطعن (${days} يوم) — ${JUDGMENT_KINDS[kind]}`,
    description: `${JUDGMENT_KINDS[kind]} صدر في ${start}؛ الميعاد ${days} يوماً من اليوم التالي، وآخر يوم ${lastDay}.${extension ? ` آخر يوم يوافق ${extension.reason} وقد يمتد قانوناً إلى ${extension.date}، والتنبيه على ${lastDay} احتياطاً.` : ''}`,
    due_at: computeDeadlineDueAt(start, days),
    reminder_at: reminder > new Date() ? localTimestamp(reminder) : null,
  };
}

// Two days before the hearing, so the task shows up on the day page in time.
// Stored like every other due date: local time with no "Z" (a UTC string fails the task edit check).
function preparationDueDate(nextSessionDate) {
  const due = new Date(`${nextSessionDate.slice(0, 10)}T09:00:00`);
  due.setDate(due.getDate() - 2);
  return localTimestamp(due);
}

function deleteSession(id) {
  if (!id) throw new Error('معرف الجلسة مطلوب');
  return casesRepo.deleteSession(id);
}

function getDailyDocket(date) {
  return casesRepo.getDailyDocket(date);
}

function checkDueCourtSessionReminders(hoursAhead = 48) {
  const due = casesRepo.getDueCourtSessionReminders(hoursAhead);
  if (due && due.length > 0) {
    for (const session of due) {
      if (!casesRepo.claimSessionReminder(session.id).changes) continue;
      const lawyerId = session.reminder_lawyer_id || session.assigned_lawyer_id || session.case_lawyer_id;
      const dateText = new Date(session.session_date).toLocaleDateString('ar-EG', {
        weekday: 'long',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });

      try {
        const notification = NotificationsService.notify({
          userId: lawyerId,
          type: 'warning',
          title: 'تذكير بجلسة محكمة قادمة ⚖️',
          message: `قضية رقم (${session.case_number}) - محكمة ${session.court_name} (${session.circuit_name || 'الدائرة'}) | الموعد: ${dateText} | المطلوب: ${session.session_reason || 'حضور المرافعة'}`,
          linkPage: 'cases',
          desktop: true,
        });
        if (!notification) casesRepo.releaseSessionReminder(session.id);
      } catch (error) {
        casesRepo.releaseSessionReminder(session.id);
        throw error;
      }
    }
  }
  return due.length;
}

function isValidDateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?$/.test(value)) {
    return false;
  }
  const [datePart, timePart] = value.replace(' ', 'T').split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, second = 0] = timePart.split(':').map(Number);
  const date = new Date(year, month - 1, day, hour, minute, second);
  return !Number.isNaN(date.getTime())
    && date.getFullYear() === year
    && date.getMonth() === month - 1
    && date.getDate() === day
    && date.getHours() === hour
    && date.getMinutes() === minute
    && date.getSeconds() === second;
}

// الميعاد القانوني يبدأ من اليوم التالي لتاريخ الحكم/الإعلان، فآخر يوم = تاريخ البداية + المدة.
function computeDeadlineDueAt(startDate, days) {
  const [year, month, day] = String(startDate).slice(0, 10).split('-').map(Number);
  const due = new Date(year, month - 1, day + Number(days), 23, 59, 0);
  if (Number.isNaN(due.getTime())) throw new Error('تاريخ بداية المدة غير صالح');
  const pad = (value) => String(value).padStart(2, '0');
  return `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T23:59:00`;
}

// Rows saved before this fix carry a UTC "...Z" time; read them back as the local time they mean.
function toLocalStamp(value) {
  return typeof value === 'string' && /(Z|[+-]\d{2}:?\d{2})$/.test(value) && !Number.isNaN(Date.parse(value)) ? localTimestamp(new Date(value)) : value;
}

function normalizeTaskData(data, existing = {}) {
  const task = { ...existing, ...data };
  task.due_at = toLocalStamp(task.due_at);
  task.reminder_at = toLocalStamp(task.reminder_at);
  if (typeof task.title !== 'string' || !task.title.trim()) {
    throw new Error('عنوان المهمة مطلوب');
  }
  task.kind = task.kind === 'deadline' ? 'deadline' : 'task';
  if (task.kind === 'deadline') {
    const days = Number(task.deadline_days);
    if (!Number.isSafeInteger(days) || days <= 0 || days > 3650) {
      throw new Error('مدة الميعاد القانوني غير صالحة');
    }
    if (!/^\d{4}-\d{2}-\d{2}/.test(String(task.deadline_start_date || ''))) {
      throw new Error('تاريخ بداية المدة القانونية مطلوب');
    }
    task.deadline_days = days;
    task.deadline_start_date = String(task.deadline_start_date).slice(0, 10);
    task.due_at = computeDeadlineDueAt(task.deadline_start_date, days);
  } else {
    task.deadline_start_date = null;
    task.deadline_days = null;
  }
  if (!isValidDateTime(task.due_at)) {
    throw new Error('موعد استحقاق المهمة غير صالح');
  }
  if (task.reminder_at && !isValidDateTime(task.reminder_at)) {
    throw new Error('موعد التذكير غير صالح');
  }
  if (task.reminder_at && new Date(task.reminder_at) > new Date(task.due_at)) {
    throw new Error('موعد التذكير يجب أن يكون قبل موعد استحقاق المهمة');
  }
  if (!['low', 'normal', 'high'].includes(task.priority || 'normal')) {
    throw new Error('أولوية المهمة غير صالحة');
  }
  if (!['pending', 'in_progress', 'completed', 'cancelled'].includes(task.status || 'pending')) {
    throw new Error('حالة المهمة غير صالحة');
  }
  for (const key of ['assigned_lawyer_id', 'session_id']) {
    if (task[key] != null && task[key] !== '') {
      const id = Number(task[key]);
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error(key === 'session_id' ? 'الجلسة المرتبطة غير صالحة' : 'المحامي المسؤول غير صالح');
      }
      task[key] = id;
    } else {
      task[key] = null;
    }
  }
  if (task.session_id) {
    const session = casesRepo.getSessionById(task.session_id);
    if (!session || Number(session.case_id) !== Number(task.case_id)) {
      throw new Error('الجلسة المرتبطة لا تنتمي إلى هذه القضية');
    }
  }
  return {
    ...task,
    title: task.title.trim(),
    description: typeof task.description === 'string' ? task.description.trim() || null : null,
    priority: task.priority || 'normal',
    status: task.status || 'pending',
    reminder_at: task.reminder_at || null,
  };
}

function getTasksByCaseId(caseId) {
  if (!Number.isSafeInteger(Number(caseId)) || Number(caseId) <= 0) {
    throw new Error('معرف القضية غير صالح');
  }
  return casesRepo.getTasksByCaseId(Number(caseId));
}

function createCaseTask(data, userId) {
  const caseId = Number(data?.case_id);
  if (!Number.isSafeInteger(caseId) || caseId <= 0) throw new Error('معرف القضية غير صالح');
  const legalCase = casesRepo.getCaseById(caseId);
  if (!legalCase) throw new Error('ملف القضية غير موجود');
  const normalized = normalizeTaskData({
    ...data,
    case_id: caseId,
    assigned_lawyer_id: data.assigned_lawyer_id || userId || legalCase.assigned_lawyer_id || null,
  });
  return casesRepo.createTask({ ...normalized, created_by: userId || null });
}

function updateCaseTask(id, data) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw new Error('معرف المهمة غير صالح');
  const existing = casesRepo.getTaskById(Number(id));
  if (!existing) throw new Error('المهمة غير موجودة');
  const normalized = normalizeTaskData({ ...data, case_id: existing.case_id }, existing);
  const updates = {};
  for (const key of [
    'session_id', 'title', 'description', 'due_at', 'reminder_at',
    'assigned_lawyer_id', 'priority', 'status',
    'kind', 'deadline_start_date', 'deadline_days',
  ]) {
    if (Object.hasOwn(data, key)) updates[key] = normalized[key];
  }
  // تعديل المدة أو تاريخ بدايتها بيعيد حساب تاريخ الاستحقاق.
  if (['kind', 'deadline_start_date', 'deadline_days'].some((key) => Object.hasOwn(data, key))) {
    updates.due_at = normalized.due_at;
    updates.deadline_start_date = normalized.deadline_start_date;
    updates.deadline_days = normalized.deadline_days;
    updates.kind = normalized.kind;
  }
  return casesRepo.updateTask(Number(id), updates);
}

function deleteCaseTask(id) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw new Error('معرف المهمة غير صالح');
  const result = casesRepo.deleteTask(Number(id));
  if (!result.changes) throw new Error('المهمة غير موجودة');
  return { success: true };
}

function checkDueCaseTaskReminders() {
  const due = casesRepo.getDueCaseTaskReminders();
  for (const task of due) {
    if (!casesRepo.claimCaseTaskReminder(task.id).changes) continue;
    try {
      const notification = NotificationsService.notify({
        userId: task.reminder_lawyer_id,
        type: 'warning',
        title: task.kind === 'deadline' ? 'ميعاد قانوني على وشك الفوات ⏳' : 'تذكير بمتابعة قضية ⚖️',
        message: `القضية (${task.case_number}) - ${task.title} | ${task.kind === 'deadline' ? 'آخر يوم' : 'موعد الاستحقاق'}: ${new Date(task.due_at).toLocaleString('ar-EG')}`,
        linkPage: 'cases',
        desktop: true,
      });
      if (!notification) casesRepo.releaseCaseTaskReminder(task.id);
    } catch (error) {
      casesRepo.releaseCaseTaskReminder(task.id);
      throw error;
    }
  }
  return due.length;
}

function getCaseFinancialBreakdown(caseId) {
  if (!caseId) throw new Error('معرف القضية مطلوب');
  return casesRepo.getCaseFinancialBreakdown(caseId);
}

// ==========================================
// 3. المستندات والأرشيف
// ==========================================

function getDocumentsByCaseId(caseId) {
  if (!caseId) throw new Error('معرف القضية مطلوب');
  caseAccess.assertCaseAccess(caseId);
  return casesRepo.getDocumentsByCaseId(caseId);
}

function createDocument(data) {
  if (!data.case_id) throw new Error('معرف القضية مطلوب');
  if (!data.title?.trim()) throw new Error('عنوان المستند مطلوب');
  if (!data.source_path?.trim()) throw new Error('اختر ملفًا لإضافته إلى الأرشيف');

  return caseDocumentsService.createDocument(data);
}

function deleteDocument(id) {
  if (!id) throw new Error('معرف المستند مطلوب');
  return caseDocumentsService.deleteDocument(id);
}

function updateDocument(id, data) {
  if (!id) throw new Error('معرف المستند مطلوب');
  if (Object.hasOwn(data, 'title') && !data.title?.trim()) {
    throw new Error('عنوان المستند مطلوب');
  }
  const updated = caseDocumentsService.updateDocument(id, data);
  if (!updated) throw new Error('المستند غير موجود');
  return updated;
}

function getDocumentVersions(id) {
  if (!id) throw new Error('معرف المستند مطلوب');
  return caseDocumentsService.getVersions(id);
}

function openDocument(id, version) {
  if (!id) throw new Error('معرف المستند مطلوب');
  return caseDocumentsService.openDocument(id, version);
}

function downloadDocument(id, destinationPath, version) {
  if (!id) throw new Error('معرف المستند مطلوب');
  return caseDocumentsService.downloadDocument(id, destinationPath, version);
}

function restoreDocumentVersion(id, version, userId) {
  if (!id || !version) throw new Error('معرف المستند والنسخة مطلوبان');
  return caseDocumentsService.restoreVersion(id, version, userId);
}

// ==========================================
// 4. أمانات ومصاريف القضية
// ==========================================

function getFinancialsByCaseId(caseId) {
  if (!caseId) throw new Error('معرف القضية مطلوب');
  return casesRepo.getFinancialsByCaseId(caseId);
}

const FINANCIAL_TYPES = ['retainer_deposit', 'court_fee', 'expert_fee', 'announcement_fee', 'fee_payment', 'other_expense'];

function createFinancial(data) {
  if (!data.case_id) throw new Error('معرف القضية مطلوب');
  if (!data.type) throw new Error('نوع الحركة المالية مطلوب');
  if (!FINANCIAL_TYPES.includes(data.type)) throw new Error('نوع الحركة المالية غير صحيح');
  if (!Number.isFinite(Number(data.amount)) || Number(data.amount) <= 0) {
    throw new Error('المبلغ يجب أن يكون أكبر من الصفر');
  }

  return casesRepo.createFinancial(data);
}

function deleteFinancial(id) {
  if (!id) throw new Error('معرف الحركة المالية مطلوب');
  return casesRepo.deleteFinancial(id);
}

function updateFinancial(id, data) {
  if (!id) throw new Error('معرف الحركة المالية مطلوب');
  if (Object.hasOwn(data, 'type') && !FINANCIAL_TYPES.includes(data.type)) throw new Error('نوع الحركة المالية غير صحيح');
  if (Object.hasOwn(data, 'amount') && (!Number.isFinite(Number(data.amount)) || Number(data.amount) <= 0)) {
    throw new Error('المبلغ يجب أن يكون أكبر من الصفر');
  }
  const updated = casesRepo.updateFinancial(id, data);
  if (!updated) throw new Error('الحركة المالية غير موجودة');
  return updated;
}

// ==========================================
// 5. سجل الساعات
// ==========================================

function getTimeLogsByCaseId(caseId) {
  if (!caseId) throw new Error('معرف القضية مطلوب');
  return casesRepo.getTimeLogsByCaseId(caseId);
}

function createTimeLog(data) {
  if (!data.case_id) throw new Error('معرف القضية مطلوب');
  if (!data.lawyer_id) throw new Error('المحامي مطلوب');
  if (!Number.isFinite(Number(data.hours)) || Number(data.hours) <= 0) {
    throw new Error('عدد الساعات يجب أن يكون أكبر من صفر');
  }
  if (data.hourly_rate != null && (!Number.isFinite(Number(data.hourly_rate)) || Number(data.hourly_rate) < 0)) {
    throw new Error('سعر الساعة غير صالح');
  }
  if (!data.activity_description?.trim()) throw new Error('وصف النشاط القانوني مطلوب');

  return casesRepo.createTimeLog(data);
}

function deleteTimeLog(id) {
  if (!id) throw new Error('معرف سجل الوقت مطلوب');
  return casesRepo.deleteTimeLog(id);
}

function updateTimeLog(id, data) {
  if (!id) throw new Error('معرف سجل الوقت مطلوب');
  if (Object.hasOwn(data, 'hours') && (!Number.isFinite(Number(data.hours)) || Number(data.hours) <= 0)) {
    throw new Error('عدد الساعات يجب أن يكون أكبر من صفر');
  }
  if (Object.hasOwn(data, 'hourly_rate') && (!Number.isFinite(Number(data.hourly_rate)) || Number(data.hourly_rate) < 0)) {
    throw new Error('سعر الساعة غير صالح');
  }
  if (Object.hasOwn(data, 'activity_description') && !data.activity_description?.trim()) {
    throw new Error('وصف النشاط القانوني مطلوب');
  }
  const updated = casesRepo.updateTimeLog(id, data);
  if (!updated) throw new Error('سجل الوقت غير موجود');
  return updated;
}

// ==========================================
// 6. أمانات الموكلين (حساب منفصل عن أموال المكتب) وفواتير الأتعاب
// ==========================================

const positiveId = (value, message) => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(message);
  return id;
};

function getTrustAccount(customerId) {
  return casesRepo.getTrustAccount(positiveId(customerId, 'معرف الموكل غير صالح'));
}

function withdrawTrust(data, userId) {
  const customerId = positiveId(data?.customer_id, 'معرف الموكل غير صالح');
  if (!['fees_transfer', 'refund'].includes(data.kind)) throw new Error('نوع السحب من الأمانة غير صحيح');
  if (!Number.isFinite(Number(data.amount)) || Number(data.amount) <= 0) throw new Error('المبلغ يجب أن يكون أكبر من الصفر');
  return casesRepo.withdrawTrust({
    customer_id: customerId,
    case_id: data.case_id ? positiveId(data.case_id, 'معرف القضية غير صالح') : null,
    kind: data.kind,
    amount: Number(data.amount),
    description: typeof data.description === 'string' ? data.description.trim() || null : null,
    invoice_id: data.invoice_id ? positiveId(data.invoice_id, 'معرف الفاتورة غير صالح') : null,
    user_id: userId || null,
  });
}

function getUnbilledForCase(caseId) {
  return casesRepo.unbilledForCase(positiveId(caseId, 'معرف القضية غير صالح'));
}

function getFeeInvoices(caseId) {
  return casesRepo.getFeeInvoicesByCase(positiveId(caseId, 'معرف القضية غير صالح'));
}

function getFeeInvoice(id) {
  const invoice = casesRepo.getFeeInvoice(positiveId(id, 'معرف الفاتورة غير صالح'));
  if (!invoice) throw new Error('الفاتورة غير موجودة');
  return invoice;
}

function createFeeInvoice(data, userId) {
  const caseId = positiveId(data?.case_id, 'معرف القضية غير صالح');
  const vatRate = Number(data.vat_rate ?? 0);
  if (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100) throw new Error('نسبة الضريبة غير صالحة');
  const invoice = casesRepo.createFeeInvoice({
    case_id: caseId,
    time_log_ids: Array.isArray(data.time_log_ids) ? data.time_log_ids : [],
    expense_ids: Array.isArray(data.expense_ids) ? data.expense_ids : [],
    fee: data.fee || null,
    vat_rate: vatRate,
    notes: typeof data.notes === 'string' ? data.notes.trim() || null : null,
    user_id: userId || null,
  });
  // The tax authority queue never blocks issuing the invoice itself.
  require('./einvoice').enqueueFeeInvoice(invoice.id);
  return casesRepo.getFeeInvoice(invoice.id);
}

function voidFeeInvoice(id) {
  return casesRepo.voidFeeInvoice(positiveId(id, 'معرف الفاتورة غير صالح'));
}

function sendFeeInvoiceToEta(id) {
  const invoiceId = positiveId(id, 'معرف الفاتورة غير صالح');
  const queued = require('./einvoice').enqueueFeeInvoice(invoiceId);
  if (!queued) throw new Error('تعذر تجهيز الفاتورة للمصلحة: تأكد من تفعيل الفاتورة الإلكترونية واكتمال إعداداتها، وأن بالفاتورة بنود أتعاب');
  return casesRepo.getFeeInvoice(invoiceId);
}

function searchLegal(query, visibleTo = null) {
  return casesRepo.searchLegal(String(query || ''), visibleTo);
}

module.exports = {
  checkConflicts,
  getTrustAccount,
  withdrawTrust,
  getUnbilledForCase,
  getFeeInvoices,
  getFeeInvoice,
  createFeeInvoice,
  voidFeeInvoice,
  sendFeeInvoiceToEta,
  searchLegal,
  getAllCases,
  getCaseLawyers,
  getCaseById,
  createCase,
  updateCase,
  deleteCase,
  getCasesSummaryStats,
  getCaseStatusCounts,
  getCasesByClientId,
  getLegalClientInteractions,
  addLegalClientInteraction,
  getCustomerPowerOfAttorneys,
  createCustomerPowerOfAttorney,
  updateCustomerPowerOfAttorney,
  deleteCustomerPowerOfAttorney,
  getLegalClientsOverview,
  setLegalClientArchived,
  updateLegalClientProfile,
  getLawFirmDashboard,
  getSessionsByCaseId,
  getAllUpcomingSessions,
  getSessionById,
  createSession,
  updateSession,
  deleteSession,
  recordSessionOutcome,
  getDailyDocket,
  checkDueCourtSessionReminders,
  getTasksByCaseId,
  createCaseTask,
  updateCaseTask,
  deleteCaseTask,
  checkDueCaseTaskReminders,
  getCaseFinancialBreakdown,
  getDocumentsByCaseId,
  getDocumentVersions,
  openDocument,
  downloadDocument,
  restoreDocumentVersion,
  createDocument,
  updateDocument,
  deleteDocument,
  getFinancialsByCaseId,
  createFinancial,
  updateFinancial,
  deleteFinancial,
  getTimeLogsByCaseId,
  createTimeLog,
  updateTimeLog,
  deleteTimeLog,
};
