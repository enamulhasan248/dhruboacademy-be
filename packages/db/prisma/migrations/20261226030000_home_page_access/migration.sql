-- Home page builder access. No table changes.
-- Rules (prisma/sql/011_home_page_access.sql)
-- Home page builder access. Data only: templates and people change together, so template versions stay as they are.
-- The builder came after the permission copies of the first admins, who could therefore not open it. Those who
-- publish About and Contact get it too.
-- Applied after 001…010. On a new database there are no rows yet: the API writes the templates at start-up.
SET @app_source = 'migration', @app_action = 'HOME_PAGE_ACCESS';

UPDATE role_templates SET `keys` = JSON_ARRAY_APPEND(`keys`, '$', 'admin.homePage.view')
 WHERE role = 'ADMIN' AND JSON_CONTAINS(`keys`, '"admin.sitePages.publish"') AND NOT JSON_CONTAINS(`keys`, '"admin.homePage.view"');
UPDATE users SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'admin.homePage.view'), permissions_changed_at = UTC_TIMESTAMP(3)
 WHERE role = 'PLATFORM_ADMIN' AND JSON_CONTAINS(permissions, '"admin.sitePages.publish"') AND NOT JSON_CONTAINS(permissions, '"admin.homePage.view"');
UPDATE role_templates SET `keys` = JSON_ARRAY_APPEND(`keys`, '$', 'admin.homePage.update')
 WHERE role = 'ADMIN' AND JSON_CONTAINS(`keys`, '"admin.sitePages.publish"') AND NOT JSON_CONTAINS(`keys`, '"admin.homePage.update"');
UPDATE users SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'admin.homePage.update'), permissions_changed_at = UTC_TIMESTAMP(3)
 WHERE role = 'PLATFORM_ADMIN' AND JSON_CONTAINS(permissions, '"admin.sitePages.publish"') AND NOT JSON_CONTAINS(permissions, '"admin.homePage.update"');
UPDATE role_templates SET `keys` = JSON_ARRAY_APPEND(`keys`, '$', 'admin.homePage.publish')
 WHERE role = 'ADMIN' AND JSON_CONTAINS(`keys`, '"admin.sitePages.publish"') AND NOT JSON_CONTAINS(`keys`, '"admin.homePage.publish"');
UPDATE users SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'admin.homePage.publish'), permissions_changed_at = UTC_TIMESTAMP(3)
 WHERE role = 'PLATFORM_ADMIN' AND JSON_CONTAINS(permissions, '"admin.sitePages.publish"') AND NOT JSON_CONTAINS(permissions, '"admin.homePage.publish"');

SET @app_source = NULL, @app_action = NULL;
