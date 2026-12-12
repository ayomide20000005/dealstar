CREATE TABLE IF NOT EXISTS user_reports (
  id TEXT PRIMARY KEY,
  reported_ip_hash TEXT NOT NULL,
  room_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_reports_ip_time
  ON user_reports(reported_ip_hash, created_at);
