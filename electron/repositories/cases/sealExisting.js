// Seals, with the legal key, every sensitive value that is plain or was sealed by the vault itself (an older format).
// Safe to run on every start: values already sealed with the legal key are skipped.
const { db } = require('../../database/db');
const { transactionOf } = require('../../database/transaction');
const { sealField, sealProfileJson, isCurrent } = require('../../security/fieldCrypto');

const needsSeal = (value) => Boolean(value) && !isCurrent(value);

// One sensitive free-text column per table (fixed names, never user input).
const SEALED_TEXT_COLUMNS = [
  ['legal_case_tasks', 'description'],
  ['case_financials', 'description'],
  ['case_documents', 'notes'],
  ['client_trust_transactions', 'description'],
];

function sealExistingLegalFields() {
  let sealed = 0;
  transactionOf(db).wrap(() => {
    for (const row of db.prepare('SELECT id, power_of_attorney_num, notes, subject FROM legal_cases').all()) {
      if (!needsSeal(row.power_of_attorney_num) && !needsSeal(row.notes) && !needsSeal(row.subject)) continue;
      db.prepare('UPDATE legal_cases SET power_of_attorney_num = ?, notes = ?, subject = ? WHERE id = ?')
        .run(sealField(row.power_of_attorney_num), sealField(row.notes), sealField(row.subject), row.id);
      sealed += 1;
    }
    for (const [table, column] of SEALED_TEXT_COLUMNS) {
      for (const row of db.prepare(`SELECT id, ${column} AS value FROM ${table}`).all()) {
        if (!needsSeal(row.value)) continue;
        db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(sealField(row.value), row.id);
        sealed += 1;
      }
    }
    for (const row of db.prepare('SELECT id, decision, notes FROM court_sessions').all()) {
      if (!needsSeal(row.decision) && !needsSeal(row.notes)) continue;
      db.prepare('UPDATE court_sessions SET decision = ?, notes = ? WHERE id = ?')
        .run(sealField(row.decision), sealField(row.notes), row.id);
      sealed += 1;
    }
    for (const row of db.prepare('SELECT id, subject, details FROM legal_client_interactions').all()) {
      if (!needsSeal(row.subject) && !needsSeal(row.details)) continue;
      db.prepare('UPDATE legal_client_interactions SET subject = ?, details = ? WHERE id = ?')
        .run(sealField(row.subject), sealField(row.details), row.id);
      sealed += 1;
    }
    for (const row of db.prepare('SELECT id, number FROM customer_power_of_attorneys').all()) {
      if (!needsSeal(row.number)) continue;
      db.prepare('UPDATE customer_power_of_attorneys SET number = ? WHERE id = ?').run(sealField(row.number), row.id);
      sealed += 1;
    }
    for (const row of db.prepare("SELECT id, legal_profile FROM customers WHERE legal_profile LIKE '%national_id%'").all()) {
      const next = sealProfileJson(row.legal_profile);
      if (next === row.legal_profile) continue;
      db.prepare('UPDATE customers SET legal_profile = ? WHERE id = ?').run(next, row.id);
      sealed += 1;
    }
  })();
  return sealed;
}

module.exports = { sealExistingLegalFields };
