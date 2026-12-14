ALTER TABLE application_oauth_codes ADD COLUMN offline_access INTEGER NOT NULL DEFAULT 0 CHECK (offline_access IN (0, 1));

-- The original application session is the long-lived authorization anchor.
-- Its access expiry remains independent of refresh expiry.
CREATE TABLE application_oauth_refresh_families (
  id TEXT PRIMARY KEY REFERENCES application_oauth_sessions(id) ON DELETE CASCADE,
  idle_expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  CHECK (idle_expires_at <= absolute_expires_at)
);
CREATE INDEX idx_application_oauth_refresh_family_expiry ON application_oauth_refresh_families(idle_expires_at, absolute_expires_at);
ALTER TABLE application_oauth_sessions ADD COLUMN refresh_family_id TEXT REFERENCES application_oauth_refresh_families(id) ON DELETE CASCADE;
CREATE INDEX idx_application_oauth_sessions_family ON application_oauth_sessions(refresh_family_id);

CREATE TABLE application_oauth_refresh_tokens (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES application_oauth_refresh_families(id) ON DELETE CASCADE,
  secret_hash TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX idx_application_oauth_refresh_tokens_family ON application_oauth_refresh_tokens(family_id);
CREATE UNIQUE INDEX idx_application_oauth_refresh_current ON application_oauth_refresh_tokens(family_id) WHERE consumed_at IS NULL;
