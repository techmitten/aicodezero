-- App Store ratings and reviews (electron/server/storeApi.js). One review per
-- app per visitor; visitor_hash is a salted SHA-256 of the address, never the
-- address itself. hidden = 1 takes a review down without deleting it.
CREATE TABLE IF NOT EXISTS store_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_slug TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (app_slug, visitor_hash)
);

CREATE INDEX IF NOT EXISTS idx_store_reviews_app
  ON store_reviews (app_slug, hidden, updated_at);

CREATE INDEX IF NOT EXISTS idx_store_reviews_visitor
  ON store_reviews (visitor_hash, updated_at);
