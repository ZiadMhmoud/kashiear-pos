const { db } = require('../database/db');
const { sealField, openFields } = require('../security/fieldCrypto');

// What a client said to the firm is sealed in the table, plain in what the repository returns.
const openInteraction = (row) => openFields(row, ['subject', 'details']);

function getByCustomerId(customerId) {
  return db.prepare(`
    SELECT interaction.*, user.username AS created_by_name
    FROM legal_client_interactions interaction
    LEFT JOIN users user ON user.id = interaction.created_by
    WHERE interaction.customer_id = ?
    ORDER BY interaction.created_at DESC, interaction.id DESC
  `).all(customerId).map(openInteraction);
}

function create(data) {
  const result = db.prepare(`
    INSERT INTO legal_client_interactions
      (customer_id, created_by, type, subject, details, follow_up_date)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    data.customer_id,
    data.created_by || null,
    data.type,
    sealField(data.subject),
    sealField(data.details || null),
    data.follow_up_date || null
  );
  return openInteraction(db.prepare(`
    SELECT interaction.*, user.username AS created_by_name
    FROM legal_client_interactions interaction
    LEFT JOIN users user ON user.id = interaction.created_by
    WHERE interaction.id = ?
  `).get(result.lastInsertRowid));
}

module.exports = { getByCustomerId, create };
