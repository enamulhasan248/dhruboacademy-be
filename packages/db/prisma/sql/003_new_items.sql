-- Rules for the Brief NEW-item tables (D-015 DB/API, approved 2026-12-03). Applied after 001 and 002.
ALTER TABLE course_reviews
  ADD CONSTRAINT chk_course_reviews_rating CHECK (rating BETWEEN 1 AND 5),
  ADD CONSTRAINT chk_course_reviews_hidden CHECK (status = 'VISIBLE' OR hidden_reason IS NOT NULL);

ALTER TABLE node_restore_requests
  ADD CONSTRAINT chk_restore_requests_resolved CHECK ((status = 'REQUESTED') = (resolved_at IS NULL));

ALTER TABLE contact_messages
  ADD CONSTRAINT chk_contact_messages_email CHECK (REGEXP_LIKE(email, '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$')),
  ADD CONSTRAINT chk_contact_messages_handled CHECK ((status = 'NEW') = (handled_at IS NULL));
