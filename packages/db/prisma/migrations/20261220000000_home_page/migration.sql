-- Home page builder (W3-36). No table changes.
-- Rules (prisma/sql/007_home_page.sql)
-- Home page builder (W3-36): site page 'homepage' holds everything below the hero carousel and the footer.
-- Applied after 001…006.
ALTER TABLE site_pages DROP CHECK chk_site_pages_page;
ALTER TABLE site_pages ADD CONSTRAINT chk_site_pages_page CHECK (page IN ('about', 'contact', 'home', 'homepage'));
