-- Pricing access (D-057). No table changes.
-- Rules (prisma/sql/009_pricing_access.sql)
-- Pricing access (D-057): admins may set course prices; teachers get pricing and coupons only when someone gives
-- them. Data only. Templates and people change together, so template versions stay as they are.
-- Applied after 001…008. On a new database there are no rows yet: the API writes the templates at start-up.
SET @app_source = 'migration', @app_action = 'PRICING_ACCESS';

UPDATE role_templates SET `keys` = JSON_ARRAY_APPEND(`keys`, '$', 'admin.courses.setPrice')
 WHERE role = 'ADMIN' AND JSON_CONTAINS(`keys`, '"admin.courses.view"') AND NOT JSON_CONTAINS(`keys`, '"admin.courses.setPrice"');

-- Only admins who can open the courses page: an action also brings its page.
UPDATE users SET permissions = JSON_ARRAY_APPEND(permissions, '$', 'admin.courses.setPrice'), permissions_changed_at = UTC_TIMESTAMP(3)
 WHERE role = 'PLATFORM_ADMIN' AND JSON_CONTAINS(permissions, '"admin.courses.view"') AND NOT JSON_CONTAINS(permissions, '"admin.courses.setPrice"');

-- COALESCE: a person left without any key keeps an empty list; NULL would get the template again at start-up.
UPDATE role_templates
   SET `keys` = COALESCE((SELECT JSON_ARRAYAGG(j.k) FROM JSON_TABLE(`keys`, '$[*]' COLUMNS (k VARCHAR(100) PATH '$')) j WHERE j.k NOT LIKE 'studio.pricing.%'), JSON_ARRAY())
 WHERE role = 'TEACHER' AND JSON_SEARCH(`keys`, 'one', 'studio.pricing.%') IS NOT NULL;

UPDATE users
   SET permissions = COALESCE((SELECT JSON_ARRAYAGG(j.k) FROM JSON_TABLE(permissions, '$[*]' COLUMNS (k VARCHAR(100) PATH '$')) j WHERE j.k NOT LIKE 'studio.pricing.%'), JSON_ARRAY()),
       permissions_changed_at = UTC_TIMESTAMP(3)
 WHERE role = 'TEACHER' AND JSON_SEARCH(permissions, 'one', 'studio.pricing.%') IS NOT NULL;

SET @app_source = NULL, @app_action = NULL;
