export const ROOM_SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  terms_text TEXT,
  terms_version INTEGER NOT NULL DEFAULT 0,
  qa_daily_limit INTEGER,
  qa_total_limit INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  user_id TEXT PRIMARY KEY,
  team_id TEXT,
  role TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE TABLE IF NOT EXISTS terms_accepted (
  user_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  terms_version INTEGER NOT NULL,
  accepted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, team_id, terms_version)
);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail_json TEXT NOT NULL,
  ip TEXT NOT NULL,
  user_agent TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_target ON audit (target_type, target_id);
CREATE INDEX IF NOT EXISTS audit_user ON audit (user_id);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('folder','document')),
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nodes_parent ON nodes (parent_id);
CREATE TABLE IF NOT EXISTS grants (
  team_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  right TEXT NOT NULL,
  PRIMARY KEY (team_id, node_id)
);
CREATE TABLE IF NOT EXISTS versions (
  doc_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  page_count INTEGER,
  status TEXT NOT NULL CHECK (status IN ('processing','ready','failed')),
  error TEXT,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  PRIMARY KEY (doc_id, n)
);
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  team_id TEXT NOT NULL,
  asked_by TEXT NOT NULL,
  asked_by_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  doc_id TEXT,
  parent_id TEXT,
  status TEXT NOT NULL,
  assigned_to TEXT,
  answer TEXT,
  answered_by TEXT,
  answered_at TEXT,
  disclosure TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS questions_team ON questions (team_id);
`;
