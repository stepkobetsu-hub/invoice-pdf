CREATE TABLE mfc_oauth_states (
  state_hash TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX idx_mfc_oauth_states_expiry ON mfc_oauth_states(expires_at);

CREATE TABLE mfc_oauth_tokens (
  token_id TEXT PRIMARY KEY CHECK(token_id = 'invoice'),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  scope TEXT NOT NULL,
  access_expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
