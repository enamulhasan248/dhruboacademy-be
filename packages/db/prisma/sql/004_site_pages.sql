-- Site pages (W3-28…30) and the contact form taking email or phone. Applied after 001, 002 and 003.
ALTER TABLE site_pages
  ADD CONSTRAINT chk_site_pages_page CHECK (page IN ('about', 'contact')),
  ADD CONSTRAINT chk_site_pages_published CHECK (
    (version = 0 AND content IS NULL AND published_at IS NULL AND published_by_id IS NULL)
    OR (version > 0 AND content IS NOT NULL AND published_at IS NOT NULL AND published_by_id IS NOT NULL)),
  ADD CONSTRAINT chk_site_pages_draft CHECK ((draft IS NULL) = (draft_saved_at IS NULL));
ALTER TABLE site_page_versions
  ADD CONSTRAINT chk_site_page_versions_version CHECK (version > 0);

-- History is append-only: a published version is never edited or removed.
DROP TRIGGER IF EXISTS trg_site_page_versions_bu;
CREATE TRIGGER trg_site_page_versions_bu BEFORE UPDATE ON site_page_versions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SITE_VERSION_IMMUTABLE: published versions are kept as they are';
DROP TRIGGER IF EXISTS trg_site_page_versions_bd;
CREATE TRIGGER trg_site_page_versions_bd BEFORE DELETE ON site_page_versions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SITE_VERSION_IMMUTABLE: published versions are kept as they are';

-- Contact form: email or phone, at least one. NULL passes a CHECK, so the email format rule stays as is.
ALTER TABLE contact_messages
  ADD CONSTRAINT chk_contact_messages_reach CHECK (email IS NOT NULL OR phone IS NOT NULL),
  ADD CONSTRAINT chk_contact_messages_phone CHECK (REGEXP_LIKE(phone, '^\\+8801[3-9][0-9]{8}$'));
