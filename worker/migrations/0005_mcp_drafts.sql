-- Drafts made through the AI Code Zero connector for Claude
-- (electron/server/mcpApi.js, mcpDrafts.js). No accounts: id is an
-- unguessable link and edit_key_hash the SHA-256 of the key that changes the
-- draft. Times are milliseconds since 1970. Expired rows are deleted the next
-- time a draft is made.
CREATE TABLE IF NOT EXISTS mcp_drafts (
  id TEXT PRIMARY KEY,
  edit_key_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  studio TEXT NOT NULL CHECK (studio IN ('app', 'website', 'game')),
  html TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_drafts_updated ON mcp_drafts (updated_at);
CREATE INDEX IF NOT EXISTS idx_mcp_drafts_expires ON mcp_drafts (expires_at);
