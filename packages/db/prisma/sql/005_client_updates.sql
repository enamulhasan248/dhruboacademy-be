-- Client updates 2026-12-18: home carousel page, course hashtags, Bangla removed. Applied after 001…004.
ALTER TABLE site_pages DROP CHECK chk_site_pages_page;
ALTER TABLE site_pages ADD CONSTRAINT chk_site_pages_page CHECK (page IN ('about', 'contact', 'home'));

-- The API checks each tag; the database only keeps the column a list.
ALTER TABLE courses ADD CONSTRAINT chk_courses_hashtags CHECK (hashtags IS NULL OR JSON_TYPE(hashtags) = 'ARRAY');

-- Bangla is no longer offered: e-mails and links go out in English. Audited as a system change.
SET @app_source = 'MIGRATION', @app_action = 'LOCALE_BN_REMOVED';
UPDATE users SET preferred_locale = 'en' WHERE preferred_locale = 'bn';
SET @app_source = NULL, @app_action = NULL;
