-- Two-step sign-in with an authenticator app.
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_enabled_at TEXT;
-- The last time step a code was accepted for, so a code cannot be used twice.
ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;

-- A room can refuse anyone who has not turned two-step sign-in on.
ALTER TABLE rooms ADD COLUMN require_two_step INTEGER NOT NULL DEFAULT 0;

-- Sign-ins, failures and account changes. Rows are only ever added.
CREATE TABLE security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  firm_id TEXT,
  user_id TEXT,
  email TEXT NOT NULL,
  event TEXT NOT NULL,
  detail TEXT,
  ip TEXT NOT NULL,
  user_agent TEXT NOT NULL
);
CREATE INDEX security_events_firm ON security_events(firm_id, id);
