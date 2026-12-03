// Waste log: food thrown away (spoiled, dropped, a wrong order...). Each entry
// keeps the cost at the time, so a later price change never rewrites old waste.
const SQL = `
CREATE TABLE IF NOT EXISTS waste_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    variant_id INTEGER NOT NULL,
    warehouse_id INTEGER NOT NULL,
    quantity REAL NOT NULL CHECK(quantity > 0),
    unit_cost REAL NOT NULL DEFAULT 0 CHECK(unit_cost >= 0),
    reason TEXT NOT NULL CHECK(reason IN ('spoiled', 'expired', 'prep_error', 'dropped', 'returned', 'staff_meal', 'other')),
    notes TEXT,
    user_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE,
    FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_waste_log_created ON waste_log(created_at);
CREATE INDEX IF NOT EXISTS idx_waste_log_variant ON waste_log(variant_id);
`;

function ensureWasteLog(database) {
  database.exec(SQL);
}

module.exports = { ensureWasteLog, WASTE_LOG_SQL: SQL };
