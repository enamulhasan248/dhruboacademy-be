-- 20261203000000_new_items wrote the pattern with single backslashes. In a MySQL string literal "\s" is
-- just "s", so the check rejected every email containing the letter s (e.g. @shikhi.example). Same
-- pattern as chk_users_email_format.
ALTER TABLE contact_messages DROP CHECK chk_contact_messages_email;
ALTER TABLE contact_messages
  ADD CONSTRAINT chk_contact_messages_email CHECK (REGEXP_LIKE(email, '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'));
