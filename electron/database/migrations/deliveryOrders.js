// Orders that arrive from delivery apps (through the Worker inbox) or are typed in by phone, waiting for the restaurant to accept them.
function ensureDeliveryOrders(dbInstance) {
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS delivery_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      external_id TEXT NOT NULL,
      customer_name TEXT,
      phone TEXT,
      address TEXT,
      notes TEXT,
      items_json TEXT NOT NULL,
      app_total REAL,
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'rejected')),
      reject_reason TEXT,
      sale_id INTEGER,
      received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      decided_at DATETIME,
      UNIQUE (source, external_id)
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_orders_status ON delivery_orders(status, id);
  `);
  const columns = new Set(dbInstance.prepare('PRAGMA table_info(delivery_orders)').all().map((c) => c.name));
  if (!columns.has('delivery_fee')) dbInstance.exec('ALTER TABLE delivery_orders ADD COLUMN delivery_fee REAL');
  if (!columns.has('payment_method')) dbInstance.exec('ALTER TABLE delivery_orders ADD COLUMN payment_method TEXT');
}

module.exports = { ensureDeliveryOrders };
