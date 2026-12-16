-- Two database users. The app can read and write rows but cannot change the
-- schema, drop or truncate tables (TRUNCATE bypasses triggers and needs DROP),
-- or create / drop triggers. Run once as an admin; replace the passwords.
CREATE USER IF NOT EXISTS 'edtech_migrator'@'%' IDENTIFIED BY 'change-me-migrator';
GRANT ALL PRIVILEGES ON edtech.* TO 'edtech_migrator'@'%';
GRANT ALL PRIVILEGES ON edtech_shadow.* TO 'edtech_migrator'@'%';

CREATE USER IF NOT EXISTS 'edtech_app'@'%' IDENTIFIED BY 'change-me-app';
GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON edtech.* TO 'edtech_app'@'%';

-- Read-only user for analytics / BI.
CREATE USER IF NOT EXISTS 'edtech_readonly'@'%' IDENTIFIED BY 'change-me-ro';
GRANT SELECT ON edtech.* TO 'edtech_readonly'@'%';
