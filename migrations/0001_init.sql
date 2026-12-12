CREATE TABLE IF NOT EXISTS chat_rooms (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE TABLE IF NOT EXISTS pitch_decks (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  uploader_session_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pitch_decks_room_id ON pitch_decks(room_id);
