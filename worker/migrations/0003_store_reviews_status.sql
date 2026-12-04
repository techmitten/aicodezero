-- Hold new App Store reviews as 'pending' until approved by an admin.
-- Existing public reviews (hidden = 0) stay 'approved'; hidden ones become 'rejected'.
ALTER TABLE store_reviews
  ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending', 'approved', 'rejected'));

UPDATE store_reviews SET status = CASE WHEN hidden = 1 THEN 'rejected' ELSE 'approved' END;

CREATE INDEX IF NOT EXISTS idx_store_reviews_status
  ON store_reviews (status, updated_at);

CREATE INDEX IF NOT EXISTS idx_store_reviews_app_status
  ON store_reviews (app_slug, status, updated_at);
