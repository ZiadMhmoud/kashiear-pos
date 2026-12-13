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
