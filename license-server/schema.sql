-- One row per machine: the first time it ever asked for the time. That is its trial start.
CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  first_seen INTEGER NOT NULL
);

-- One row per published work order (customer car tracking).
-- token stores sha256(URL token) so plaintext links never rest in D1; key_hash = sha256 of the desktop's write key.
CREATE TABLE IF NOT EXISTS tracking (
  token TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Hashed address of each machine that started a trial, with when. A new machine from the same address within
-- 30 days inherits that start (reinstall / new device id does not give a fresh trial).
CREATE TABLE IF NOT EXISTS trial_ips (
  ip_hash TEXT PRIMARY KEY,
  first_seen INTEGER NOT NULL
);

-- Delivery-app orders waiting for the desktop to collect them. inbox_owners.key_hash = sha256 of the desktop's key.
CREATE TABLE IF NOT EXISTS inbox_owners (
  token TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbox_token ON inbox(token, id);

-- The customer's answer to a quote on the tracking page (approve / decline), until the desktop confirms it.
CREATE TABLE IF NOT EXISTS tracking_decisions (
  token TEXT PRIMARY KEY,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'decline')),
  decided_at INTEGER NOT NULL
);

-- Cloud customers sync storage (per device/shop)
CREATE TABLE IF NOT EXISTS cloud_customers (
  uuid TEXT NOT NULL,
  device_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  loyalty_points INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  tier TEXT,
  rating INTEGER,
  extra_json TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, uuid)
);
CREATE INDEX IF NOT EXISTS idx_cloud_customers_device ON cloud_customers(device_id);
CREATE INDEX IF NOT EXISTS idx_cloud_customers_phone ON cloud_customers(device_id, phone);

-- Cloud subscriptions & license certificates storage
CREATE TABLE IF NOT EXISTS cloud_subscriptions (
  device_id TEXT PRIMARY KEY,
  hwid TEXT NOT NULL,
  store_name TEXT NOT NULL,
  owner_name TEXT,
  phone TEXT,
  business_type TEXT,
  plan_type TEXT NOT NULL,
  license_key TEXT,
  activated_at INTEGER NOT NULL,
  expires_at INTEGER,
  certificate_number TEXT UNIQUE,
  certificate_data TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cloud_subscriptions_hwid ON cloud_subscriptions(hwid);
CREATE INDEX IF NOT EXISTS idx_cloud_subscriptions_phone ON cloud_subscriptions(phone);


-- Who may sync a device's customers. A trial copy claims its device here on first sync;
-- an activated copy's licence overrides the claim (see customerSyncOwner in src/index.js).
CREATE TABLE IF NOT EXISTS customer_sync_owners (
  device_id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Errors sent by installed copies (POST /api/errors). Kept 30 days.
CREATE TABLE IF NOT EXISTS error_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  version TEXT,
  context TEXT NOT NULL,
  message TEXT,
  stack TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_error_reports_device ON error_reports(device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_error_reports_created ON error_reports(created_at);

-- "Rate Fox" reviews (POST /api/reviews). One row per person per device; a new review replaces the old one.
CREATE TABLE IF NOT EXISTS fox_reviews (
  device_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tags TEXT,
  comment TEXT,
  consent INTEGER NOT NULL DEFAULT 0,
  sector TEXT,
  app_version TEXT,
  business_name TEXT,
  business_logo TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_fox_reviews_public ON fox_reviews(consent, rating, updated_at);

-- One licence key, one device: the first device to present a key pins its full device id (key_hash = sha256 of the normalised key).
CREATE TABLE IF NOT EXISTS license_claims (
  key_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL
);

-- The server half of each law firm recovery key (see legalKeyRoutes). device_id = the PC that holds it now.
CREATE TABLE IF NOT EXISTS legal_keys (
  key_id TEXT PRIMARY KEY,
  share TEXT NOT NULL,
  device_id TEXT NOT NULL,
  registered_at INTEGER NOT NULL,
  redeemed_at INTEGER,
  released INTEGER NOT NULL DEFAULT 0
);
