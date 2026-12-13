// A lawyer opens only their own cases; an admin (or `cases.view_all`) sees all; sensitive actions leave an audit row.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
let mockSession = null;
jest.mock('../../electron/services/auth.service', () => ({
  getCurrentSession: () => mockSession,
  requireAdmin: () => {},
  getPermissionsForUser: (user) => (user.role === 'admin' ? ['*'] : ['cases.view', 'cases.manage']),
}));
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const caseAccess = require('../../electron/services/caseAccess.service');
const casesService = require('../../electron/services/cases.service');
const casesRepository = require('../../electron/repositories/cases.repository');

describe('case isolation', () => {
  let adminId; let lawyerA; let lawyerB; let caseA; let caseB; let sessionB; let documentB;

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    runAllMigrations();
    const addUser = (name, role) => Number(db.prepare("INSERT INTO users (username, password_hash, role, full_name, is_active) VALUES (?, 'x', ?, ?, 1)").run(name, role, name).lastInsertRowid);
    adminId = addUser('admin1', 'admin');
    lawyerA = addUser('lawyerA', 'cashier');
    lawyerB = addUser('lawyerB', 'cashier');
    const clientId = Number(db.prepare("INSERT INTO customers (name, phone) VALUES ('client', '01012345678')").run().lastInsertRowid);
    const addCase = (lawyer, no) => Number(db.prepare("INSERT INTO legal_cases (case_number, court_name, opponent_name, subject, client_id, assigned_lawyer_id, status) VALUES (?, 'court', 'opp', 'subj', ?, ?, 'active')").run(no, clientId, lawyer).lastInsertRowid);
    caseA = addCase(lawyerA, '1');
    caseB = addCase(lawyerB, '2');
    sessionB = Number(db.prepare("INSERT INTO court_sessions (case_id, session_date, status) VALUES (?, '2030-01-01T10:00', 'scheduled')").run(caseB).lastInsertRowid);
    documentB = casesRepository.createDocument({
      case_id: caseB,
      title: 'restricted document',
      file_path: 'D:\\restricted.pdf',
      file_size: 1,
    }).id;
  });
  afterAll(() => {
    console.log.mockRestore();
    closeDatabase();
  });

  it("a lawyer opens their own case but not another lawyer's", () => {
    mockSession = { id: lawyerA, role: 'cashier' };
    expect(() => caseAccess.assertCaseAccess(caseA)).not.toThrow();
    expect(() => caseAccess.assertCaseAccess(caseB)).toThrow(caseAccess.DENIED);
  });

  it("records (session, etc.) of another lawyer's case are refused too", () => {
    mockSession = { id: lawyerA, role: 'cashier' };
    expect(() => caseAccess.assertRecordAccess('session', sessionB)).toThrow(caseAccess.DENIED);
  });

  it('service methods enforce case and document access without relying on IPC wrappers', async () => {
    mockSession = { id: lawyerA, role: 'cashier' };

    expect(() => casesService.getCaseById(caseB)).toThrow(caseAccess.DENIED);
    expect(() => casesService.updateCase(caseB, { subject: 'changed' })).toThrow(caseAccess.DENIED);
    expect(() => casesService.deleteCase(caseB)).toThrow(caseAccess.DENIED);
    expect(() => casesService.getDocumentsByCaseId(caseB)).toThrow(caseAccess.DENIED);
    expect(() => casesService.getDocumentVersions(documentB)).toThrow(caseAccess.DENIED);
    expect(() => casesService.downloadDocument(documentB, 'D:\\copy.pdf')).toThrow(caseAccess.DENIED);
    expect(() => casesService.updateDocument(documentB, { title: 'changed' })).toThrow(caseAccess.DENIED);
    expect(() => casesService.deleteDocument(documentB)).toThrow(caseAccess.DENIED);
    expect(() => casesService.restoreDocumentVersion(documentB, 1, lawyerA)).toThrow(caseAccess.DENIED);
    expect(() => casesService.createDocument({
      case_id: caseB,
      title: 'unauthorized',
      source_path: 'D:\\missing.pdf',
    })).toThrow(caseAccess.DENIED);
    await expect(Promise.resolve().then(() => casesService.openDocument(documentB)))
      .rejects.toThrow(caseAccess.DENIED);
  });

  it('service list queries cannot be widened with caller-supplied visibility filters', () => {
    mockSession = { id: lawyerA, role: 'cashier' };
    expect(casesService.getAllCases({ visible_to: null }).map((row) => row.id)).toEqual([caseA]);
    expect(casesService.getCasesSummaryStats(null).total_cases).toBe(1);
  });

  it("lists are limited to the lawyer's own cases", () => {
    mockSession = { id: lawyerA, role: 'cashier' };
    expect([...caseAccess.allowedCaseIds()]).toEqual([caseA]);
    expect(caseAccess.visibility()).toEqual({ userId: lawyerA, open: false });
  });

  it('an admin sees every case', () => {
    mockSession = { id: adminId, role: 'admin' };
    expect(() => caseAccess.assertCaseAccess(caseB)).not.toThrow();
    expect(caseAccess.allowedCaseIds()).toBeNull();
  });

  it('the setting legal_case_isolation = 0 turns the check off', () => {
    mockSession = { id: lawyerA, role: 'cashier' };
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('legal_case_isolation', '0')").run();
    expect(() => caseAccess.assertCaseAccess(caseB)).not.toThrow();
    db.prepare("DELETE FROM settings WHERE key = 'legal_case_isolation'").run();
  });

  it('a confidential case stays closed to other lawyers even when isolation is off', () => {
    mockSession = { id: lawyerA, role: 'cashier' };
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('legal_case_isolation', '0')").run();
    const secret = Number(db.prepare("INSERT INTO legal_cases (case_number, court_name, opponent_name, subject, client_id, assigned_lawyer_id, status, is_confidential) VALUES ('3', 'court', 'opp', 'subj', (SELECT id FROM customers LIMIT 1), ?, 'active', 1)").run(lawyerB).lastInsertRowid);
    expect(() => caseAccess.assertCaseAccess(caseB)).not.toThrow();
    expect(() => caseAccess.assertCaseAccess(secret)).toThrow(caseAccess.DENIED);
    expect(caseAccess.allowedCaseIds().has(secret)).toBe(false);
    const casesRepo = require('../../electron/repositories/cases.repository');
    expect(casesRepo.getAllCases({ visible_to: caseAccess.visibility() }).map((c) => c.id)).not.toContain(secret);
    mockSession = { id: lawyerB, role: 'cashier' };
    expect(() => caseAccess.assertCaseAccess(secret)).not.toThrow();
    db.prepare("DELETE FROM settings WHERE key = 'legal_case_isolation'").run();
  });

  it('summary and dashboard figures count only the visible cases', () => {
    const casesRepo = require('../../electron/repositories/cases.repository');
    const all = casesRepo.getCasesSummaryStats(null).total_cases;
    const own = casesRepo.getCasesSummaryStats({ userId: lawyerA, open: false }).total_cases;
    expect(own).toBe(1);
    expect(all).toBeGreaterThan(own);
    const dash = casesRepo.getLawFirmDashboard('2030-01-01', '2030-01-07', { userId: lawyerA, open: false });
    expect(dash.sessionStats.today_sessions || 0).toBe(0); // the only session belongs to lawyer B's case
  });

  it('a sensitive action writes an audit row with the user and the case', () => {
    mockSession = { id: lawyerA, role: 'cashier', username: 'lawyerA' };
    caseAccess.audit('case opened', { caseId: caseA });
    const row = db.prepare("SELECT * FROM cashier_audit_logs WHERE action_type = 'case_activity' ORDER BY id DESC").get();
    expect(row.user_id).toBe(lawyerA);
    expect(row.details).toContain(`#${caseA}`);
  });
});
