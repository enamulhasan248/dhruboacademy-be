-- Menu permissions (W3-32…35): super admin flag, per-person keys, one template per role. Applied after 001…005.
-- Templates and the first copy for existing admins / teachers are written by the API at start-up
-- (PermissionsService), from the catalog in packages/shared.
ALTER TABLE role_templates
  ADD CONSTRAINT chk_role_templates_role CHECK (role IN ('ADMIN', 'TEACHER')),
  ADD CONSTRAINT chk_role_templates_keys CHECK (JSON_TYPE(`keys`) = 'ARRAY');
ALTER TABLE users
  ADD CONSTRAINT chk_users_super_admin CHECK (is_super_admin = 0 OR role = 'PLATFORM_ADMIN'),
  ADD CONSTRAINT chk_users_permissions CHECK (permissions IS NULL OR JSON_TYPE(permissions) = 'ARRAY');
