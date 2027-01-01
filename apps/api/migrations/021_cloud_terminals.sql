-- All opaque credentials are stored as digests. Nothing references devices or application grants.
CREATE TABLE cloud_terminal_config (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  digest TEXT NOT NULL
);

CREATE TABLE cloud_terminal_codes (
  code_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_hash TEXT NOT NULL,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('interactive', 'offline')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX cloud_code_expiry ON cloud_terminal_codes(expires_at);
CREATE INDEX cloud_code_account ON cloud_terminal_codes(account_id);

CREATE TABLE cloud_terminals (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  client_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('interactive', 'offline')),
  created_at INTEGER NOT NULL,
  access_hash TEXT NOT NULL UNIQUE,
  access_until INTEGER NOT NULL,
  idle_until INTEGER NOT NULL,
  absolute_until INTEGER NOT NULL,
  revoked_at INTEGER,
  revoke_reason TEXT
);
CREATE INDEX cloud_terminal_owner ON cloud_terminals(account_id, revoked_at);
CREATE INDEX cloud_terminal_expiry ON cloud_terminals(idle_until);

CREATE TABLE cloud_terminal_refresh (
  token_hash TEXT PRIMARY KEY,
  terminal_id TEXT NOT NULL REFERENCES cloud_terminals(id) ON DELETE CASCADE,
  consumed_at INTEGER
);
CREATE UNIQUE INDEX cloud_terminal_current_refresh ON cloud_terminal_refresh(terminal_id) WHERE consumed_at IS NULL;
CREATE INDEX cloud_refresh_family ON cloud_terminal_refresh(terminal_id);

-- A disable/re-enable cycle or a password change must not revive a code or a family.
CREATE TRIGGER cloud_terminal_account_invalidated
AFTER UPDATE OF disabled_at, is_allowed, password_version ON accounts
WHEN NEW.disabled_at IS NOT NULL OR NEW.is_allowed <> 1 OR NEW.password_version <> OLD.password_version
BEGIN
  DELETE FROM cloud_terminal_codes WHERE account_id = NEW.id;
  UPDATE cloud_terminals SET revoked_at = unixepoch(), revoke_reason = 'account'
    WHERE account_id = NEW.id AND revoked_at IS NULL;
END;
