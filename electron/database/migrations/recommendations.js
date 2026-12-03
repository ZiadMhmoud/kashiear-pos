// What the owner did with each smart recommendation: dismissed it, snoozed it,
// or acted on it. Dismissed / snoozed rows hide the recommendation for a while;
// acted rows (with a saving estimate) feed the "what the system saved you" figure.
// This is a local record of one shop's choices, so it is not in the sync tables.
const SQL = `
CREATE TABLE IF NOT EXISTS insight_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    insight_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL CHECK(action IN ('dismissed', 'snoozed', 'acted')),
    snooze_until DATETIME,
    impact_egp REAL NOT NULL DEFAULT 0 CHECK(impact_egp >= 0),
    saved_egp REAL NOT NULL DEFAULT 0 CHECK(saved_egp >= 0),
    saving_type TEXT CHECK(saving_type IS NULL OR saving_type IN ('stockout', 'dead_stock')),
    ref_type TEXT,
    ref_id INTEGER,
    user_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_insight_actions_insight ON insight_actions(insight_id, created_at);
CREATE INDEX IF NOT EXISTS idx_insight_actions_created ON insight_actions(action, created_at);
`;

function ensureRecommendations(database) {
  database.exec(SQL);
}

module.exports = { ensureRecommendations, RECOMMENDATIONS_SQL: SQL };
