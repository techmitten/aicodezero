-- App Store votes (electron/server/storeApi.js) replace ratings and reviews:
-- one thumbs up or down per app per visitor, no text, no approval, no
-- account. visitor_hash is a salted SHA-256 of the visitor's address, never
-- the address itself. The old store_reviews table is left in place (unused).
CREATE TABLE IF NOT EXISTS store_votes (
  app_slug TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (app_slug, visitor_hash)
);

CREATE INDEX IF NOT EXISTS idx_store_votes_visitor
  ON store_votes (visitor_hash, updated_at);
