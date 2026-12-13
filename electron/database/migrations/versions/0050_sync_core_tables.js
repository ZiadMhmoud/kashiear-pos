// Core tables (employees, categories, branches, warehouses, roles, attendance, audit log) join cloud sync:
// each gets uuid / updated_at columns, the triggers that keep them current, and delete tombstones.
const { ensureSyncMetadata, ensureDeleteTombstones } = require('../syncMetadata');

module.exports = {
  up(db) {
    ensureSyncMetadata(db);
    ensureDeleteTombstones(db);
  },
};
