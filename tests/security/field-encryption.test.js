// National id, power-of-attorney numbers and case notes are sealed in the table and plain in what the app reads.
const originalUserDataDir = process.env.FOX_USER_DATA_DIR;
process.env.FOX_USER_DATA_DIR = ':memory:';
const { db, runAllMigrations, closeDatabase } = require('../../electron/database/db');
if (originalUserDataDir === undefined) delete process.env.FOX_USER_DATA_DIR;
else process.env.FOX_USER_DATA_DIR = originalUserDataDir;

const casesRepo = require('../../electron/repositories/cases.repository');
const customersRepo = require('../../electron/repositories/customers.repository');
const { sealExistingLegalFields } = require('../../electron/repositories/cases/sealExisting');
const { isSealed } = require('../../electron/security/fieldCrypto');

describe('legal field encryption', () => {
  let clientId;
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    runAllMigrations();
    clientId = Number(db.prepare("INSERT INTO customers (name, phone) VALUES ('client', '01012345678')").run().lastInsertRowid);
  });
  afterAll(() => {
    console.log.mockRestore();
    closeDatabase();
  });

  it('case POA number and notes are sealed on disk and plain when read', () => {
    const created = casesRepo.createCase({
      case_number: '1', court_name: 'court', client_id: clientId, opponent_name: 'opp', subject: 's',
      power_of_attorney_num: 'POA-1452', notes: 'privileged note',
    });
    const raw = db.prepare('SELECT power_of_attorney_num, notes FROM legal_cases WHERE id = ?').get(created.id);
    expect(isSealed(raw.power_of_attorney_num)).toBe(true);
    expect(isSealed(raw.notes)).toBe(true);
    expect(created.power_of_attorney_num).toBe('POA-1452');
    expect(casesRepo.getAllCases({})[0].notes).toBe('privileged note');

    const updated = casesRepo.updateCase(created.id, { notes: 'changed' });
    expect(updated.notes).toBe('changed');
    expect(isSealed(db.prepare('SELECT notes FROM legal_cases WHERE id = ?').get(created.id).notes)).toBe(true);
  });

  it('court session decision and notes are sealed on disk, plain when read, and still searchable', () => {
    const caseId = db.prepare('SELECT id FROM legal_cases').get().id;
    const session = casesRepo.createSession({ case_id: caseId, session_date: '2030-01-01T10:00', decision: 'secret ruling', notes: 'secret remark' });
    const raw = db.prepare('SELECT decision, notes FROM court_sessions WHERE id = ?').get(session.id);
    expect(isSealed(raw.decision)).toBe(true);
    expect(isSealed(raw.notes)).toBe(true);
    expect(session.decision).toBe('secret ruling');
    expect(casesRepo.getSessionsByCaseId(caseId)[0].notes).toBe('secret remark');
    expect(casesRepo.updateSession(session.id, { decision: 'new ruling' }).decision).toBe('new ruling');
    expect(isSealed(db.prepare('SELECT decision FROM court_sessions WHERE id = ?').get(session.id).decision)).toBe(true);
    expect(casesRepo.getAllCases({ search: 'remark' }).map((c) => c.id)).toContain(caseId);

    db.prepare("UPDATE court_sessions SET decision = 'old plain', notes = 'old plain note'").run();
    expect(sealExistingLegalFields()).toBeGreaterThanOrEqual(1);
    expect(isSealed(db.prepare('SELECT notes FROM court_sessions').get().notes)).toBe(true);
    expect(casesRepo.getSessionById(session.id).decision).toBe('old plain');
  });

  it('client interactions are sealed, read back plain, searchable and sealed by the one-time pass', () => {
    const interactions = require('../../electron/repositories/legalClientInteractions.repository');
    const made = interactions.create({ customer_id: clientId, type: 'note', subject: 'private subject', details: 'private detail' });
    const raw = db.prepare('SELECT subject, details FROM legal_client_interactions WHERE id = ?').get(made.id);
    expect(isSealed(raw.subject)).toBe(true);
    expect(isSealed(raw.details)).toBe(true);
    expect(made.subject).toBe('private subject');
    expect(interactions.getByCustomerId(clientId)[0].details).toBe('private detail');
    expect(casesRepo.getAllCases({ search: 'private detail' }).length).toBeGreaterThan(0);
    db.prepare("UPDATE legal_client_interactions SET subject = 'old plain', details = NULL").run();
    expect(sealExistingLegalFields()).toBeGreaterThanOrEqual(1);
    expect(interactions.getByCustomerId(clientId)[0].subject).toBe('old plain');
  });

  it('case subject, task and expense descriptions and document notes are sealed, read back plain and searchable', () => {
    const raw = (sql, id) => db.prepare(sql).get(id);
    const created = casesRepo.createCase({ case_number: '2', court_name: 'court', client_id: clientId, opponent_name: 'o', subject: 'zzsubjectzz' });
    expect(isSealed(raw('SELECT subject FROM legal_cases WHERE id = ?', created.id).subject)).toBe(true);
    expect(created.subject).toBe('zzsubjectzz');
    expect(casesRepo.updateCase(created.id, { subject: 'changed subject' }).subject).toBe('changed subject');

    const task = casesRepo.createTask({ case_id: created.id, title: 'file memo', description: 'qqtaskqq', due_at: '2030-01-01T10:00' });
    expect(isSealed(raw('SELECT description FROM legal_case_tasks WHERE id = ?', task.id).description)).toBe(true);
    expect(task.description).toBe('qqtaskqq');

    const money = casesRepo.createFinancial({ case_id: created.id, type: 'court_fee', amount: 50, description: 'wwexpenseww', paid_by_client: 0 });
    expect(isSealed(raw('SELECT description FROM case_financials WHERE id = ?', money.id).description)).toBe(true);
    expect(money.description).toBe('wwexpenseww');
    expect(casesRepo.getFinancialsByCaseId(created.id).some((f) => f.description === 'wwexpenseww')).toBe(true);
    expect(casesRepo.unbilledForCase(created.id).expenses[0].description).toBe('wwexpenseww');

    const doc = casesRepo.createDocument({ case_id: created.id, title: 'memo', file_path: 'x.pdf', notes: 'eenoteee' });
    expect(isSealed(raw('SELECT notes FROM case_documents WHERE id = ?', doc.id).notes)).toBe(true);
    expect(casesRepo.getDocumentById(doc.id).notes).toBe('eenoteee');

    for (const word of ['changed subject', 'qqtaskqq', 'wwexpenseww', 'eenoteee']) {
      expect(casesRepo.getAllCases({ search: word }).map((c) => c.id)).toContain(created.id);
    }

    db.prepare("UPDATE legal_case_tasks SET description = 'old'").run();
    db.prepare("UPDATE case_financials SET description = 'old'").run();
    db.prepare("UPDATE case_documents SET notes = 'old'").run();
    db.prepare("UPDATE legal_cases SET subject = 'old subject'").run();
    expect(sealExistingLegalFields()).toBeGreaterThanOrEqual(4);
    expect(isSealed(raw('SELECT notes FROM case_documents WHERE id = ?', doc.id).notes)).toBe(true);
    expect(casesRepo.getCaseById(created.id).subject).toBe('old subject');
    expect(casesRepo.getCaseById(created.id).documents[0].notes).toBe('old');
  });

  it('client POA number is sealed and read back plain', () => {
    const mandate = customersRepo.createPowerOfAttorney({ customer_id: clientId, number: '777', issued_at: '2026-01-01', scope: 'all' });
    expect(mandate.number).toBe('777');
    expect(isSealed(db.prepare('SELECT number FROM customer_power_of_attorneys WHERE id = ?').get(mandate.id).number)).toBe(true);
    expect(customersRepo.updatePowerOfAttorney(mandate.id, { number: '888' }).number).toBe('888');
    expect(customersRepo.getPowerOfAttorneys(clientId)[0].number).toBe('888');
  });

  it('national id inside the legal profile is sealed and read back plain', () => {
    customersRepo.updateLegalProfile(clientId, JSON.stringify({ kind: 'person', national_id: '29901011234567' }));
    const raw = db.prepare('SELECT legal_profile FROM customers WHERE id = ?').get(clientId).legal_profile;
    expect(raw).not.toContain('29901011234567');
    expect(JSON.parse(customersRepo.getById(clientId).legal_profile).national_id).toBe('29901011234567');
    expect(JSON.parse(customersRepo.getAll().find((c) => c.id === clientId).legal_profile).national_id).toBe('29901011234567');
  });

  it('rows saved in plain form are sealed by the one-time pass and still read the same', () => {
    db.prepare("UPDATE legal_cases SET notes = 'old plain note', power_of_attorney_num = 'OLD-1'").run();
    db.prepare("UPDATE customer_power_of_attorneys SET number = 'OLD-2'").run();
    db.prepare('UPDATE customers SET legal_profile = ? WHERE id = ?').run(JSON.stringify({ national_id: '30001011234567' }), clientId);
    expect(sealExistingLegalFields()).toBeGreaterThanOrEqual(3);
    expect(isSealed(db.prepare('SELECT notes FROM legal_cases').get().notes)).toBe(true);
    expect(casesRepo.getAllCases({})[0].notes).toBe('old plain note');
    expect(customersRepo.getPowerOfAttorneys(clientId)[0].number).toBe('OLD-2');
    expect(JSON.parse(customersRepo.getById(clientId).legal_profile).national_id).toBe('30001011234567');
    expect(sealExistingLegalFields()).toBe(0);
  });
});
