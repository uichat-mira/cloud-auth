CREATE TABLE browser_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  secret_hash TEXT NOT NULL,
  csrf_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT
);
CREATE INDEX idx_browser_sessions_account ON browser_sessions(account_id);
CREATE INDEX idx_browser_sessions_expiry ON browser_sessions(expires_at);
ALTER TABLE sessions ADD COLUMN browser_session_id TEXT REFERENCES browser_sessions(id) ON DELETE CASCADE;
CREATE INDEX idx_sessions_browser_session ON sessions(browser_session_id);
