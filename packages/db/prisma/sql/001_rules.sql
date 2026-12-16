-- =============================================================================
-- 001_rules.sql — everything Prisma cannot model
-- MySQL 8.0.16+ (8.4 LTS recommended)
--
-- Contents
--   0. Collations Prisma can't express
--   1. Helper functions (UUIDv7, settings)
--   2. CHECK constraints
--   3. Business-rule triggers, per table
--   4. Stored procedures (multi-row operations that must be atomic)
--   5. Read helpers (visibility, access, progress)
--   6. Views for admin screens and jobs
--   7. Seed: platform_settings
--
-- How to apply: paste into an empty Prisma migration (`prisma migrate dev
-- --create-only --name rules`). The file uses no DELIMITER statements: Prisma
-- and mysql2 (multipleStatements) send it as one batch and the server parses
-- each compound statement itself. To run it with the `mysql` CLI instead, use
-- tools/apply-sql.mjs.
--
-- Error contract: every rule raises SQLSTATE 45000 with MESSAGE_TEXT
-- '<CODE>: <detail>'. NestJS maps <CODE> to an HTTP error in one filter.
--
-- Server requirements: time_zone = '+00:00'; binlog_format = ROW;
-- log_bin_trust_function_creators = 1 (managed MySQL, e.g. RDS parameter group).
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 0. Collations
-- Fractional-index sort keys mix upper- and lower-case letters and must compare
-- byte-wise. utf8mb4_0900_ai_ci would treat 'a0' and 'A0' as equal.
-- Prisma does not diff column collations, so this survives later migrations
-- as long as nobody changes the column's type in schema.prisma. If that ever
-- happens, re-run this block.
-- -----------------------------------------------------------------------------
ALTER TABLE content_nodes  MODIFY sort_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL;
ALTER TABLE quiz_questions MODIFY sort_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL;
ALTER TABLE quiz_options   MODIFY sort_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL;


-- -----------------------------------------------------------------------------
-- 1. Helper functions
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS fn_uuid7;
-- RFC 9562 UUIDv7, lower-case, same format as Prisma's uuid(7).
CREATE FUNCTION fn_uuid7() RETURNS CHAR(36) NOT DETERMINISTIC NO SQL
BEGIN
  DECLARE v_ms  BIGINT UNSIGNED DEFAULT FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);
  DECLARE v_r   CHAR(20) DEFAULT HEX(RANDOM_BYTES(10));
  DECLARE v_h   CHAR(32);
  SET v_h = CONCAT(
    LPAD(HEX(v_ms), 12, '0'),
    '7', SUBSTRING(v_r, 1, 3),
    SUBSTRING('89ab', (CONV(SUBSTRING(v_r, 4, 1), 16, 10) & 3) + 1, 1), SUBSTRING(v_r, 5, 3),
    SUBSTRING(v_r, 8, 12));
  RETURN LOWER(CONCAT(SUBSTRING(v_h, 1, 8), '-', SUBSTRING(v_h, 9, 4), '-',
                      SUBSTRING(v_h, 13, 4), '-', SUBSTRING(v_h, 17, 4), '-',
                      SUBSTRING(v_h, 21, 12)));
END;

DROP FUNCTION IF EXISTS fn_setting_num;
-- Numeric policy value from platform_settings, or the default when missing.
CREATE FUNCTION fn_setting_num(p_key VARCHAR(64), p_default DECIMAL(14,2))
RETURNS DECIMAL(14,2) NOT DETERMINISTIC READS SQL DATA
BEGIN
  DECLARE v DECIMAL(14,2) DEFAULT NULL;
  SET v = (SELECT CAST(JSON_UNQUOTE(`value`) AS DECIMAL(14,2))
             FROM platform_settings WHERE setting_key = p_key);
  RETURN IFNULL(v, p_default);
END;

DROP FUNCTION IF EXISTS fn_is_platform_admin;
CREATE FUNCTION fn_is_platform_admin(p_user CHAR(36))
RETURNS TINYINT NOT DETERMINISTIC READS SQL DATA
BEGIN
  RETURN EXISTS (SELECT 1 FROM users
                  WHERE id = p_user AND role = 'PLATFORM_ADMIN' AND status = 'ACTIVE');
END;


-- -----------------------------------------------------------------------------
-- 2. CHECK constraints (enforced since MySQL 8.0.16)
-- -----------------------------------------------------------------------------

ALTER TABLE users
  ADD CONSTRAINT chk_users_email_norm     CHECK (email_normalized = LOWER(TRIM(email))),
  ADD CONSTRAINT chk_users_email_format   CHECK (REGEXP_LIKE(email_normalized, '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$')),
  ADD CONSTRAINT chk_users_phone_format   CHECK (phone IS NULL OR REGEXP_LIKE(phone, '^\\+[1-9][0-9]{7,14}$')),
  ADD CONSTRAINT chk_users_phone_verified CHECK (phone_verified_at IS NULL OR phone IS NOT NULL),
  ADD CONSTRAINT chk_users_verified_phone CHECK (verified_phone IS NULL OR verified_phone = phone),
  ADD CONSTRAINT chk_users_temp_password  CHECK (must_change_password = 0 OR temp_password_expires_at IS NOT NULL),
  ADD CONSTRAINT chk_users_status_reason  CHECK (status = 'ACTIVE' OR status_reason IS NOT NULL),
  ADD CONSTRAINT chk_users_full_name      CHECK (CHAR_LENGTH(TRIM(full_name)) > 0);

ALTER TABLE verification_tokens
  ADD CONSTRAINT chk_vt_attempts CHECK (attempts <= max_attempts),
  ADD CONSTRAINT chk_vt_channel  CHECK ((purpose = 'PHONE_VERIFY') = (channel = 'SMS'));

ALTER TABLE auth_sessions
  ADD CONSTRAINT chk_sessions_revoked CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL));

ALTER TABLE courses
  ADD CONSTRAINT chk_courses_slug         CHECK (REGEXP_LIKE(slug, '^[a-z0-9]+(-[a-z0-9]+)*$', 'c')),
  ADD CONSTRAINT chk_courses_title        CHECK (CHAR_LENGTH(TRIM(title)) > 0),
  ADD CONSTRAINT chk_courses_price        CHECK (price >= 0),
  ADD CONSTRAINT chk_courses_currency     CHECK (currency = 'BDT'),
  ADD CONSTRAINT chk_courses_deleted      CHECK (deleted_at IS NULL OR status <> 'PUBLISHED'),
  ADD CONSTRAINT chk_courses_published_at CHECK (status <> 'PUBLISHED' OR published_at IS NOT NULL);

ALTER TABLE course_teachers
  ADD CONSTRAINT chk_ct_removed CHECK ((status = 'REMOVED') = (removed_at IS NOT NULL));

ALTER TABLE content_nodes
  ADD CONSTRAINT chk_nodes_root         CHECK ((node_type = 'CHAPTER') = (parent_id IS NULL)),
  ADD CONSTRAINT chk_nodes_free_preview CHECK (is_free_preview = 0 OR node_type = 'LESSON'),
  ADD CONSTRAINT chk_nodes_depth        CHECK (depth <= 3),
  ADD CONSTRAINT chk_nodes_sort_key     CHECK (REGEXP_LIKE(sort_key, '^[0-9A-Za-z]+$', 'c')),
  ADD CONSTRAINT chk_nodes_title        CHECK (CHAR_LENGTH(TRIM(title)) > 0),
  ADD CONSTRAINT chk_nodes_published_at CHECK (status <> 'PUBLISHED' OR published_at IS NOT NULL),
  ADD CONSTRAINT chk_nodes_deleted      CHECK ((deleted_at IS NULL) = (delete_batch_id IS NULL));

ALTER TABLE content_revisions
  ADD CONSTRAINT chk_rev_text_no_media CHECK (content_kind <> 'TEXT' OR media_asset_id IS NULL),
  ADD CONSTRAINT chk_rev_media_needed  CHECK (status = 'DRAFT' OR content_kind = 'TEXT' OR media_asset_id IS NOT NULL),
  ADD CONSTRAINT chk_rev_published     CHECK (status = 'DRAFT' OR (published_at IS NOT NULL AND published_by_id IS NOT NULL)),
  ADD CONSTRAINT chk_rev_superseded    CHECK ((status = 'SUPERSEDED') = (superseded_at IS NOT NULL)),
  ADD CONSTRAINT chk_rev_title         CHECK (CHAR_LENGTH(TRIM(title)) > 0);

ALTER TABLE media_assets
  ADD CONSTRAINT chk_media_public_images CHECK (visibility = 'PRIVATE' OR kind = 'IMAGE'),
  ADD CONSTRAINT chk_media_ready         CHECK (status <> 'READY' OR ready_at IS NOT NULL),
  ADD CONSTRAINT chk_media_deleted       CHECK ((status = 'DELETED') = (deleted_at IS NOT NULL)),
  ADD CONSTRAINT chk_media_video_host    CHECK (kind = 'VIDEO' OR provider = 'S3'),
  ADD CONSTRAINT chk_media_size          CHECK (size_bytes IS NULL OR size_bytes <= 21474836480);

ALTER TABLE quizzes
  ADD CONSTRAINT chk_quiz_pass       CHECK (pass_percent BETWEEN 0 AND 100),
  ADD CONSTRAINT chk_quiz_time_limit CHECK (time_limit_seconds IS NULL OR time_limit_seconds > 0),
  ADD CONSTRAINT chk_quiz_attempts   CHECK (max_attempts IS NULL OR max_attempts >= 1);

ALTER TABLE quiz_questions
  ADD CONSTRAINT chk_qq_points   CHECK (points > 0),
  ADD CONSTRAINT chk_qq_sort_key CHECK (REGEXP_LIKE(sort_key, '^[0-9A-Za-z]+$', 'c'));

ALTER TABLE quiz_options
  ADD CONSTRAINT chk_qo_label    CHECK (CHAR_LENGTH(TRIM(label)) > 0),
  ADD CONSTRAINT chk_qo_sort_key CHECK (REGEXP_LIKE(sort_key, '^[0-9A-Za-z]+$', 'c'));

ALTER TABLE quiz_attempts
  ADD CONSTRAINT chk_qa_submitted CHECK (status <> 'SUBMITTED' OR (submitted_at IS NOT NULL AND score_points IS NOT NULL
                                         AND max_points IS NOT NULL AND score_percent IS NOT NULL AND passed IS NOT NULL)),
  ADD CONSTRAINT chk_qa_score     CHECK (score_points IS NULL OR max_points IS NULL OR (score_points >= 0 AND score_points <= max_points)),
  ADD CONSTRAINT chk_qa_percent   CHECK (score_percent IS NULL OR score_percent BETWEEN 0 AND 100);

ALTER TABLE enrollments
  ADD CONSTRAINT chk_enr_purchase CHECK (source <> 'PURCHASE' OR order_id IS NOT NULL),
  ADD CONSTRAINT chk_enr_grant    CHECK (source <> 'MANUAL_GRANT' OR (granted_by_id IS NOT NULL AND grant_reason IS NOT NULL)),
  ADD CONSTRAINT chk_enr_revoked  CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL)),
  ADD CONSTRAINT chk_enr_reason   CHECK (status <> 'REVOKED' OR revoke_reason IS NOT NULL);

ALTER TABLE lesson_progress
  ADD CONSTRAINT chk_lp_completed CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL));

ALTER TABLE coupons
  ADD CONSTRAINT chk_coupon_code_norm  CHECK (code_normalized = UPPER(TRIM(code))),
  ADD CONSTRAINT chk_coupon_code       CHECK (REGEXP_LIKE(code_normalized, '^[A-Z0-9_-]{3,40}$', 'c')),
  ADD CONSTRAINT chk_coupon_value      CHECK (discount_value > 0),
  ADD CONSTRAINT chk_coupon_percent    CHECK (discount_type <> 'PERCENT' OR discount_value <= 100),
  ADD CONSTRAINT chk_coupon_cap        CHECK (max_discount_amount IS NULL OR (discount_type = 'PERCENT' AND max_discount_amount > 0)),
  ADD CONSTRAINT chk_coupon_min        CHECK (min_order_amount IS NULL OR min_order_amount >= 0),
  ADD CONSTRAINT chk_coupon_limits     CHECK ((max_redemptions IS NULL OR max_redemptions >= 1) AND per_user_limit >= 1),
  ADD CONSTRAINT chk_coupon_window     CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at);

ALTER TABLE coupon_redemptions
  ADD CONSTRAINT chk_cr_amount   CHECK (discount_amount > 0),
  ADD CONSTRAINT chk_cr_redeemed CHECK (status <> 'REDEEMED' OR redeemed_at IS NOT NULL),
  ADD CONSTRAINT chk_cr_released CHECK (status <> 'RELEASED' OR released_at IS NOT NULL);

ALTER TABLE orders
  ADD CONSTRAINT chk_orders_currency  CHECK (currency = 'BDT'),
  ADD CONSTRAINT chk_orders_amounts   CHECK (list_price >= 0 AND discount_amount >= 0 AND discount_amount <= list_price
                                             AND total_amount = list_price - discount_amount),
  ADD CONSTRAINT chk_orders_refunded  CHECK (refunded_amount >= 0 AND refunded_amount <= total_amount),
  ADD CONSTRAINT chk_orders_coupon    CHECK (coupon_id IS NOT NULL OR discount_amount = 0),
  ADD CONSTRAINT chk_orders_paid_at   CHECK (status NOT IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED') OR paid_at IS NOT NULL),
  ADD CONSTRAINT chk_orders_order_no  CHECK (REGEXP_LIKE(order_no, '^ORD-[0-9]{4}-[0-9]{6,}$', 'c'));

ALTER TABLE payments
  ADD CONSTRAINT chk_pay_amount    CHECK (amount > 0),
  ADD CONSTRAINT chk_pay_currency  CHECK (currency = 'BDT'),
  ADD CONSTRAINT chk_pay_validated CHECK (status NOT IN ('VALIDATED', 'DUPLICATE', 'REJECTED') OR (val_id IS NOT NULL
                                          AND validated_amount = amount AND validated_currency = 'BDT' AND validated_at IS NOT NULL)),
  ADD CONSTRAINT chk_pay_store_amt CHECK (store_amount IS NULL OR (store_amount >= 0 AND store_amount <= amount));

ALTER TABLE refunds
  ADD CONSTRAINT chk_refund_amount    CHECK (amount > 0),
  ADD CONSTRAINT chk_refund_currency  CHECK (currency = 'BDT'),
  ADD CONSTRAINT chk_refund_reason    CHECK (CHAR_LENGTH(TRIM(reason)) > 0),
  ADD CONSTRAINT chk_refund_override  CHECK (override_window = 0 OR override_reason IS NOT NULL),
  ADD CONSTRAINT chk_refund_completed CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
  ADD CONSTRAINT chk_refund_failed    CHECK (status <> 'FAILED' OR failure_reason IS NOT NULL);

ALTER TABLE course_revenue_shares
  ADD CONSTRAINT chk_crs_percent CHECK (share_percent > 0 AND share_percent <= 100),
  ADD CONSTRAINT chk_crs_period  CHECK (effective_to IS NULL OR effective_to > effective_from);

ALTER TABLE teacher_earnings
  ADD CONSTRAINT chk_te_sale       CHECK (entry_type <> 'SALE' OR (amount > 0 AND order_id IS NOT NULL AND refund_id IS NULL)),
  ADD CONSTRAINT chk_te_reversal   CHECK (entry_type <> 'REVERSAL' OR (amount < 0 AND refund_id IS NOT NULL AND order_id IS NOT NULL)),
  ADD CONSTRAINT chk_te_adjustment CHECK (entry_type <> 'ADJUSTMENT' OR (amount <> 0 AND note IS NOT NULL AND created_by_id IS NOT NULL)),
  ADD CONSTRAINT chk_te_base       CHECK (base_amount >= 0);

ALTER TABLE teacher_payouts
  ADD CONSTRAINT chk_tp_amount    CHECK (amount > 0),
  ADD CONSTRAINT chk_tp_currency  CHECK (currency = 'BDT'),
  ADD CONSTRAINT chk_tp_cancelled CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL));

ALTER TABLE transaction_logs
  ADD CONSTRAINT chk_tl_amount   CHECK (amount > 0),
  ADD CONSTRAINT chk_tl_sides    CHECK (debit_account <> credit_account),
  ADD CONSTRAINT chk_tl_teacher  CHECK ((debit_account = 'TEACHER_PAYABLE' OR credit_account = 'TEACHER_PAYABLE') = (teacher_id IS NOT NULL)),
  ADD CONSTRAINT chk_tl_currency CHECK (currency = 'BDT');

ALTER TABLE ad_spend
  ADD CONSTRAINT chk_ad_amount   CHECK (amount >= 0),
  ADD CONSTRAINT chk_ad_currency CHECK (currency = 'BDT');

ALTER TABLE analytics_events
  ADD CONSTRAINT chk_ae_engaged CHECK (engaged_ms IS NULL OR engaged_ms <= 7200000);


-- -----------------------------------------------------------------------------
-- 3. Business-rule triggers
-- -----------------------------------------------------------------------------

-- ===== users =================================================================

DROP TRIGGER IF EXISTS trg_users_bi;
CREATE TRIGGER trg_users_bi BEFORE INSERT ON users FOR EACH ROW
BEGIN
  SET NEW.email_normalized = LOWER(TRIM(NEW.email));
  SET NEW.verified_phone   = IF(NEW.phone_verified_at IS NOT NULL, NEW.phone, NULL);
  IF NEW.password_hash IS NOT NULL AND NEW.password_changed_at IS NULL THEN
    SET NEW.password_changed_at = UTC_TIMESTAMP(3);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_users_bu;
CREATE TRIGGER trg_users_bu BEFORE UPDATE ON users FOR EACH ROW
BEGIN
  SET NEW.email_normalized = LOWER(TRIM(NEW.email));

  -- A changed address is unverified unless the same statement verifies it.
  IF NEW.email_normalized <> OLD.email_normalized AND NEW.email_verified_at <=> OLD.email_verified_at THEN
    SET NEW.email_verified_at = NULL;
  END IF;
  IF NOT (NEW.phone <=> OLD.phone) AND NEW.phone_verified_at <=> OLD.phone_verified_at THEN
    SET NEW.phone_verified_at = NULL;
  END IF;
  SET NEW.verified_phone = IF(NEW.phone_verified_at IS NOT NULL, NEW.phone, NULL);

  IF NOT (NEW.password_hash <=> OLD.password_hash) THEN
    SET NEW.password_changed_at = UTC_TIMESTAMP(3);
  END IF;

  -- Never leave the platform without an active super admin.
  IF OLD.role = 'PLATFORM_ADMIN' AND OLD.status = 'ACTIVE'
     AND (NEW.role <> 'PLATFORM_ADMIN' OR NEW.status <> 'ACTIVE')
     AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'PLATFORM_ADMIN' AND status = 'ACTIVE' AND id <> OLD.id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LAST_PLATFORM_ADMIN: cannot demote or suspend the last active platform admin';
  END IF;

  -- A teacher still assigned to courses can't become a student.
  IF NEW.role = 'STUDENT' AND OLD.role <> 'STUDENT'
     AND EXISTS (SELECT 1 FROM course_teachers WHERE user_id = OLD.id AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'USER_HAS_TEACHING_ASSIGNMENTS: remove the user from all courses first';
  END IF;

  IF NEW.status <> 'ACTIVE' AND NEW.status_reason IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STATUS_REASON_REQUIRED: suspending or deactivating needs a reason';
  END IF;
  IF NEW.status = 'ACTIVE' AND OLD.status <> 'ACTIVE' THEN
    SET NEW.status_reason = NULL;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_users_au;
CREATE TRIGGER trg_users_au AFTER UPDATE ON users FOR EACH ROW
BEGIN
  -- A-02: suspension / deactivation kills every session at once.
  IF NEW.status <> 'ACTIVE' AND OLD.status = 'ACTIVE' THEN
    UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'USER_SUSPENDED'
     WHERE user_id = NEW.id AND revoked_at IS NULL;
  END IF;
  -- Password change / reset: old sessions and open reset links die.
  IF NOT (NEW.password_hash <=> OLD.password_hash) THEN
    UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'PASSWORD_CHANGED'
     WHERE user_id = NEW.id AND revoked_at IS NULL;
    UPDATE verification_tokens SET invalidated_at = UTC_TIMESTAMP(3)
     WHERE user_id = NEW.id AND purpose = 'PASSWORD_RESET' AND consumed_at IS NULL AND invalidated_at IS NULL;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_users_bd;
CREATE TRIGGER trg_users_bd BEFORE DELETE ON users FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'USER_DELETE_FORBIDDEN: deactivate and anonymise instead';

-- ===== auth_sessions =========================================================

DROP TRIGGER IF EXISTS trg_sessions_bi;
CREATE TRIGGER trg_sessions_bi BEFORE INSERT ON auth_sessions FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'USER_NOT_ACTIVE: suspended or deactivated users cannot sign in';
  END IF;
  IF NEW.expires_at <= UTC_TIMESTAMP(3) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SESSION_EXPIRED: expires_at is in the past';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_sessions_bu;
CREATE TRIGGER trg_sessions_bu BEFORE UPDATE ON auth_sessions FOR EACH ROW
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NOT (NEW.revoked_at <=> OLD.revoked_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SESSION_REVOKED: a revoked session cannot be revived';
  END IF;
  IF NEW.user_id <> OLD.user_id OR NEW.family_id <> OLD.family_id OR NEW.token_hash <> OLD.token_hash THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SESSION_IMMUTABLE: rotate by inserting a new session';
  END IF;
END;

-- ===== verification_tokens ===================================================

DROP TRIGGER IF EXISTS trg_vt_bi;
CREATE TRIGGER trg_vt_bi BEFORE INSERT ON verification_tokens FOR EACH ROW
BEGIN
  SET NEW.live_guard = IF(NEW.consumed_at IS NULL AND NEW.invalidated_at IS NULL, 1, NULL);
  IF NEW.expires_at <= UTC_TIMESTAMP(3) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TOKEN_EXPIRED: expires_at is in the past';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_vt_bu;
CREATE TRIGGER trg_vt_bu BEFORE UPDATE ON verification_tokens FOR EACH ROW
BEGIN
  IF (OLD.consumed_at IS NOT NULL AND NOT (NEW.consumed_at <=> OLD.consumed_at))
     OR (OLD.invalidated_at IS NOT NULL AND NOT (NEW.invalidated_at <=> OLD.invalidated_at)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TOKEN_ALREADY_USED: consumed or invalidated tokens are final';
  END IF;
  IF NEW.consumed_at IS NOT NULL AND OLD.consumed_at IS NULL THEN
    IF OLD.invalidated_at IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TOKEN_ALREADY_USED: token was invalidated';
    END IF;
    IF UTC_TIMESTAMP(3) > OLD.expires_at THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TOKEN_EXPIRED: token has expired';
    END IF;
    IF OLD.attempts >= OLD.max_attempts THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TOKEN_LOCKED: too many wrong attempts';
    END IF;
  END IF;
  SET NEW.live_guard = IF(NEW.consumed_at IS NULL AND NEW.invalidated_at IS NULL, 1, NULL);
END;

-- ===== courses ===============================================================

DROP TRIGGER IF EXISTS trg_courses_bi;
CREATE TRIGGER trg_courses_bi BEFORE INSERT ON courses FOR EACH ROW
BEGIN
  SET NEW.slug = LOWER(TRIM(NEW.slug));
  IF EXISTS (SELECT 1 FROM course_slug_redirects WHERE old_slug = NEW.slug) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SLUG_TAKEN: slug is a redirect of another course';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.course_admin_id
                    AND role IN ('TEACHER', 'PLATFORM_ADMIN') AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_COURSE_ADMIN: course admin must be an active teacher';
  END IF;
  IF NEW.status <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_MUST_START_AS_DRAFT: publish after adding lessons';
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: a course cannot be created deleted';
  END IF;
  IF NEW.price > 0 AND NEW.price < fn_setting_num('gateway_min_amount', 10) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PRICE_BELOW_GATEWAY_MIN: price must be 0 or at least the gateway minimum';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_courses_ai;
CREATE TRIGGER trg_courses_ai AFTER INSERT ON courses FOR EACH ROW
BEGIN
  -- Decision #8: the creator / named admin is a teacher of the course.
  INSERT INTO course_teachers (id, course_id, user_id, status, show_on_course_page, display_order,
                               added_by_id, added_at, updated_at)
  VALUES (fn_uuid7(), NEW.id, NEW.course_admin_id, 'ACTIVE', 1, 0,
          NEW.created_by_id, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));
END;

DROP TRIGGER IF EXISTS trg_courses_bu;
CREATE TRIGGER trg_courses_bu BEFORE UPDATE ON courses FOR EACH ROW
BEGIN
  SET NEW.slug = LOWER(TRIM(NEW.slug));
  IF NEW.slug <> OLD.slug
     AND EXISTS (SELECT 1 FROM course_slug_redirects WHERE old_slug = NEW.slug AND course_id <> OLD.id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SLUG_TAKEN: slug is a redirect of another course';
  END IF;

  IF NEW.currency <> OLD.currency OR NEW.created_by_id <> OLD.created_by_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_FIELD_IMMUTABLE: currency and creator never change';
  END IF;

  IF NEW.course_admin_id <> OLD.course_admin_id
     AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.course_admin_id
                        AND role IN ('TEACHER', 'PLATFORM_ADMIN') AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_COURSE_ADMIN: course admin must be an active teacher';
  END IF;

  IF NEW.price <> OLD.price AND NEW.price > 0 AND NEW.price < fn_setting_num('gateway_min_amount', 10) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PRICE_BELOW_GATEWAY_MIN: price must be 0 or at least the gateway minimum';
  END IF;

  IF NEW.status = 'PUBLISHED' AND OLD.status <> 'PUBLISHED' THEN
    IF NEW.deleted_at IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_DELETED: restore the course before publishing';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM content_nodes WHERE course_id = OLD.id AND node_type = 'LESSON'
                      AND status = 'PUBLISHED' AND deleted_at IS NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_HAS_NO_PUBLISHED_LESSONS: publish at least one lesson first';
    END IF;
    SET NEW.published_at = UTC_TIMESTAMP(3);
    SET NEW.first_published_at = COALESCE(OLD.first_published_at, NEW.published_at);
  END IF;

  -- Soft delete (CA-02). Paid students have lifetime access, so a course with
  -- active students can only be unpublished, not deleted.
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    IF EXISTS (SELECT 1 FROM enrollments WHERE course_id = OLD.id AND status = 'ACTIVE') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_HAS_ACTIVE_ENROLLMENTS: unpublish instead, or revoke access first';
    END IF;
    IF NEW.status = 'PUBLISHED' THEN
      SET NEW.status = 'UNPUBLISHED';
    END IF;
  END IF;
  IF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    SET NEW.deleted_by_id = NULL, NEW.delete_reason = NULL;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_courses_au;
CREATE TRIGGER trg_courses_au AFTER UPDATE ON courses FOR EACH ROW
BEGIN
  IF NEW.slug <> OLD.slug THEN
    -- Old ad links keep working; reclaiming an old slug removes its redirect.
    DELETE FROM course_slug_redirects WHERE old_slug = NEW.slug AND course_id = NEW.id;
    INSERT INTO course_slug_redirects (old_slug, course_id, created_at)
    VALUES (OLD.slug, NEW.id, UTC_TIMESTAMP(3));
  END IF;
  IF NEW.course_admin_id <> OLD.course_admin_id THEN
    -- A-03: the new admin is (re)activated as a teacher; the old admin stays a teacher.
    INSERT INTO course_teachers (id, course_id, user_id, status, show_on_course_page, display_order,
                                 added_by_id, added_at, updated_at)
    VALUES (fn_uuid7(), NEW.id, NEW.course_admin_id, 'ACTIVE', 1, 0,
            COALESCE(LEFT(@app_actor_id, 36), NEW.course_admin_id), UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE status = 'ACTIVE', removed_at = NULL, removed_by_id = NULL,
                            updated_at = UTC_TIMESTAMP(3);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_courses_bd;
CREATE TRIGGER trg_courses_bd BEFORE DELETE ON courses FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_DELETE_FORBIDDEN: use soft delete (deleted_at)';

-- ===== course_teachers =======================================================

DROP TRIGGER IF EXISTS trg_ct_bi;
CREATE TRIGGER trg_ct_bi BEFORE INSERT ON course_teachers FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id
                    AND role IN ('TEACHER', 'PLATFORM_ADMIN') AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TEACHER_ROLE_REQUIRED: only active teachers can be added to a course';
  END IF;
  IF EXISTS (SELECT 1 FROM courses WHERE id = NEW.course_id AND deleted_at IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_DELETED: course is deleted';
  END IF;
  IF NEW.status <> 'ACTIVE' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: a course teacher starts ACTIVE';
  END IF;
  SET NEW.removed_at = NULL, NEW.removed_by_id = NULL;
END;

DROP TRIGGER IF EXISTS trg_ct_bu;
CREATE TRIGGER trg_ct_bu BEFORE UPDATE ON course_teachers FOR EACH ROW
BEGIN
  IF NEW.course_id <> OLD.course_id OR NEW.user_id <> OLD.user_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_TEACHER_IMMUTABLE: course and user never change';
  END IF;
  IF NEW.status = 'REMOVED' AND OLD.status = 'ACTIVE' THEN
    IF EXISTS (SELECT 1 FROM courses WHERE id = OLD.course_id AND course_admin_id = OLD.user_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'CANNOT_REMOVE_COURSE_ADMIN: reassign the course admin first';
    END IF;
    SET NEW.removed_at = COALESCE(NEW.removed_at, UTC_TIMESTAMP(3));
    SET NEW.removed_by_id = COALESCE(NEW.removed_by_id, LEFT(@app_actor_id, 36));
  END IF;
  IF NEW.status = 'ACTIVE' AND OLD.status = 'REMOVED' THEN
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id
                      AND role IN ('TEACHER', 'PLATFORM_ADMIN') AND status = 'ACTIVE') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TEACHER_ROLE_REQUIRED: only active teachers can be added to a course';
    END IF;
    SET NEW.removed_at = NULL, NEW.removed_by_id = NULL;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_ct_bd;
CREATE TRIGGER trg_ct_bd BEFORE DELETE ON course_teachers FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_TEACHER_DELETE_FORBIDDEN: set status = REMOVED';

-- ===== content_nodes =========================================================

DROP PROCEDURE IF EXISTS sp_check_node_placement;
-- Shared by insert and move: parent type, same course, parent alive.
CREATE PROCEDURE sp_check_node_placement(IN p_course CHAR(36), IN p_parent CHAR(36),
                                         IN p_type VARCHAR(16), OUT p_depth INT)
BEGIN
  DECLARE v_ptype  VARCHAR(16) DEFAULT NULL;
  DECLARE v_pcourse CHAR(36) DEFAULT NULL;
  DECLARE v_pdepth INT DEFAULT NULL;
  DECLARE v_pdel   DATETIME(3) DEFAULT NULL;

  IF p_parent IS NULL THEN
    IF p_type <> 'CHAPTER' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_TREE: only chapters can sit at the root';
    END IF;
    SET p_depth = 0;
  ELSE
    SELECT node_type, course_id, depth, deleted_at INTO v_ptype, v_pcourse, v_pdepth, v_pdel
      FROM content_nodes WHERE id = p_parent;
    IF v_ptype IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PARENT_NOT_FOUND: parent node does not exist';
    END IF;
    IF v_pcourse <> p_course THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_COURSE_MISMATCH: parent belongs to another course';
    END IF;
    IF v_pdel IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PARENT_DELETED: parent node is deleted';
    END IF;
    IF NOT ((p_type = 'SECTION'    AND v_ptype = 'CHAPTER')
         OR (p_type = 'SUBSECTION' AND v_ptype = 'SECTION')
         OR (p_type IN ('LESSON', 'QUIZ') AND v_ptype IN ('CHAPTER', 'SECTION', 'SUBSECTION'))) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_TREE: node type not allowed under this parent';
    END IF;
    SET p_depth = v_pdepth + 1;
  END IF;
END;

DROP PROCEDURE IF EXISTS sp_check_node_publishable;
CREATE PROCEDURE sp_check_node_publishable(IN p_node CHAR(36), IN p_type VARCHAR(16))
BEGIN
  DECLARE v_quiz CHAR(36) DEFAULT NULL;
  IF p_type = 'LESSON'
     AND NOT EXISTS (SELECT 1 FROM content_revisions WHERE node_id = p_node AND status = 'PUBLISHED') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LESSON_NOT_PUBLISHABLE: publish a revision (sp_publish_lesson)';
  END IF;
  IF p_type = 'QUIZ' THEN
    SET v_quiz = (SELECT id FROM quizzes WHERE node_id = p_node);
    IF v_quiz IS NULL
       OR NOT EXISTS (SELECT 1 FROM quiz_questions WHERE quiz_id = v_quiz AND deleted_at IS NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_INVALID: a quiz needs at least one question';
    END IF;
    -- Every live question: ≥ 2 options; single / true-false exactly 1 correct;
    -- multiple ≥ 1 correct; true-false exactly 2 options.
    IF EXISTS (
      SELECT 1
        FROM quiz_questions q
        LEFT JOIN quiz_options o ON o.question_id = q.id AND o.deleted_at IS NULL
       WHERE q.quiz_id = v_quiz AND q.deleted_at IS NULL
       GROUP BY q.id, q.question_type
      HAVING COUNT(o.id) < 2
          OR (q.question_type IN ('SINGLE_CHOICE', 'TRUE_FALSE') AND SUM(o.is_correct) <> 1)
          OR (q.question_type = 'MULTIPLE_CHOICE' AND COALESCE(SUM(o.is_correct), 0) < 1)
          OR (q.question_type = 'TRUE_FALSE' AND COUNT(o.id) <> 2)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_INVALID: a question has a wrong number of options or correct answers';
    END IF;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_nodes_bi;
CREATE TRIGGER trg_nodes_bi BEFORE INSERT ON content_nodes FOR EACH ROW
BEGIN
  DECLARE v_depth INT DEFAULT 0;
  IF EXISTS (SELECT 1 FROM courses WHERE id = NEW.course_id AND deleted_at IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_DELETED: course is deleted';
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: a node cannot be created deleted';
  END IF;
  CALL sp_check_node_placement(NEW.course_id, NEW.parent_id, NEW.node_type, v_depth);
  SET NEW.depth = v_depth;
  SET NEW.sibling_scope = COALESCE(NEW.parent_id, NEW.course_id);
  SET NEW.alive_guard = 1;
  IF NEW.status = 'PUBLISHED' THEN
    CALL sp_check_node_publishable(NEW.id, NEW.node_type);
    SET NEW.published_at = UTC_TIMESTAMP(3), NEW.first_published_at = UTC_TIMESTAMP(3);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_nodes_bu;
CREATE TRIGGER trg_nodes_bu BEFORE UPDATE ON content_nodes FOR EACH ROW
BEGIN
  DECLARE v_depth INT DEFAULT 0;
  DECLARE v_pdel DATETIME(3) DEFAULT NULL;
  DECLARE v_pbatch CHAR(36) DEFAULT NULL;

  IF NEW.course_id <> OLD.course_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_COURSE_IMMUTABLE: nodes cannot move between courses';
  END IF;
  IF NEW.node_type <> OLD.node_type THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_TYPE_IMMUTABLE: create a new node instead';
  END IF;

  -- A deleted node is frozen until restored.
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NOT NULL
     AND (NOT (NEW.parent_id <=> OLD.parent_id) OR NEW.title <> OLD.title OR NEW.status <> OLD.status
          OR NEW.sort_key <> OLD.sort_key OR NEW.is_free_preview <> OLD.is_free_preview) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_DELETED: restore the node before editing it';
  END IF;

  -- Move: same rules as insert. Levels are fixed per type, so descendants
  -- keep their depth and no cycle is possible.
  IF NOT (NEW.parent_id <=> OLD.parent_id) THEN
    CALL sp_check_node_placement(NEW.course_id, NEW.parent_id, NEW.node_type, v_depth);
    SET NEW.depth = v_depth;
  ELSE
    SET NEW.depth = OLD.depth;
  END IF;
  SET NEW.sibling_scope = COALESCE(NEW.parent_id, NEW.course_id);

  -- Soft delete. sp_soft_delete_node sets one batch id for a whole subtree;
  -- a direct UPDATE may only delete a node without live children.
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    IF NEW.delete_batch_id IS NULL THEN
      IF EXISTS (SELECT 1 FROM content_nodes WHERE parent_id = OLD.id AND deleted_at IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_HAS_LIVE_CHILDREN: use CALL sp_soft_delete_node()';
      END IF;
      SET NEW.delete_batch_id = fn_uuid7();
    END IF;
    SET NEW.deleted_by_id = COALESCE(NEW.deleted_by_id, LEFT(@app_actor_id, 36));
  END IF;

  -- Restore: the parent must be alive, or be restored in the same batch by
  -- sp_restore_node (which sets @app_restore_batch).
  IF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    IF OLD.parent_id IS NOT NULL THEN
      SELECT deleted_at, delete_batch_id INTO v_pdel, v_pbatch FROM content_nodes WHERE id = NEW.parent_id;
      IF v_pdel IS NOT NULL AND NOT (v_pbatch <=> OLD.delete_batch_id AND @app_restore_batch <=> OLD.delete_batch_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PARENT_DELETED: restore the parent node first';
      END IF;
    END IF;
    SET NEW.delete_batch_id = NULL, NEW.deleted_by_id = NULL;
  END IF;
  SET NEW.alive_guard = IF(NEW.deleted_at IS NULL, 1, NULL);

  IF NEW.status = 'PUBLISHED' AND OLD.status <> 'PUBLISHED' THEN
    CALL sp_check_node_publishable(OLD.id, OLD.node_type);
    SET NEW.published_at = UTC_TIMESTAMP(3);
    SET NEW.first_published_at = COALESCE(OLD.first_published_at, NEW.published_at);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_nodes_bd;
CREATE TRIGGER trg_nodes_bd BEFORE DELETE ON content_nodes FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_HARD_DELETE_FORBIDDEN: use CALL sp_soft_delete_node()';

-- ===== media_assets ==========================================================

DROP TRIGGER IF EXISTS trg_media_bi;
CREATE TRIGGER trg_media_bi BEFORE INSERT ON media_assets FOR EACH ROW
BEGIN
  IF NEW.course_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM courses WHERE id = NEW.course_id AND deleted_at IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_DELETED: course is deleted';
  END IF;
  IF NEW.status = 'READY' AND NEW.ready_at IS NULL THEN
    SET NEW.ready_at = UTC_TIMESTAMP(3);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_media_bu;
CREATE TRIGGER trg_media_bu BEFORE UPDATE ON media_assets FOR EACH ROW
BEGIN
  IF NOT (NEW.course_id <=> OLD.course_id) OR NEW.kind <> OLD.kind OR NEW.provider <> OLD.provider THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_IMMUTABLE: course, kind and provider never change';
  END IF;
  IF OLD.status = 'DELETED' AND NEW.status <> 'DELETED' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_DELETED: upload the file again';
  END IF;
  IF NEW.status = 'READY' AND OLD.status <> 'READY' THEN
    SET NEW.ready_at = UTC_TIMESTAMP(3);
  END IF;
  -- Deleting: status DELETED and deleted_at move together (CHECK).
  IF NEW.status = 'DELETED' AND OLD.status <> 'DELETED' THEN
    SET NEW.deleted_at = COALESCE(NEW.deleted_at, UTC_TIMESTAMP(3));
    SET NEW.deleted_by_id = COALESCE(NEW.deleted_by_id, LEFT(@app_actor_id, 36));
    IF EXISTS (SELECT 1 FROM content_revisions r JOIN content_nodes n ON n.id = r.node_id
                WHERE r.media_asset_id = OLD.id AND r.status IN ('DRAFT', 'PUBLISHED') AND n.deleted_at IS NULL)
       OR EXISTS (SELECT 1 FROM content_revision_attachments a
                    JOIN content_revisions r ON r.id = a.revision_id
                    JOIN content_nodes n ON n.id = r.node_id
                   WHERE a.media_asset_id = OLD.id AND r.status IN ('DRAFT', 'PUBLISHED') AND n.deleted_at IS NULL)
       OR EXISTS (SELECT 1 FROM courses WHERE thumbnail_media_id = OLD.id)
       OR EXISTS (SELECT 1 FROM users WHERE avatar_media_id = OLD.id)
       OR EXISTS (SELECT 1 FROM quiz_questions WHERE media_asset_id = OLD.id AND deleted_at IS NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_IN_USE: a live lesson, quiz, thumbnail or avatar uses this file';
    END IF;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_media_bd;
CREATE TRIGGER trg_media_bd BEFORE DELETE ON media_assets FOR EACH ROW
BEGIN
  -- Only abandoned uploads may be hard-deleted (cleanup job); the rest are soft-deleted.
  IF OLD.status NOT IN ('PENDING_UPLOAD', 'FAILED') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_DELETE_FORBIDDEN: set status = DELETED';
  END IF;
END;

-- ===== content_revisions =====================================================

DROP PROCEDURE IF EXISTS sp_check_revision_media;
CREATE PROCEDURE sp_check_revision_media(IN p_kind VARCHAR(16), IN p_media CHAR(36),
                                         IN p_course CHAR(36), IN p_require_ready TINYINT)
BEGIN
  DECLARE v_kind VARCHAR(16) DEFAULT NULL;
  DECLARE v_course CHAR(36) DEFAULT NULL;
  DECLARE v_status VARCHAR(16) DEFAULT NULL;
  IF p_media IS NOT NULL THEN
    SELECT kind, course_id, status INTO v_kind, v_course, v_status FROM media_assets WHERE id = p_media;
    IF NOT (v_course <=> p_course) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_FROM_OTHER_COURSE: file belongs to another course';
    END IF;
    IF p_kind IS NOT NULL AND v_kind <> p_kind THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_KIND_MISMATCH: file type does not match the lesson type';
    END IF;
    IF v_status = 'DELETED' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_DELETED: file is deleted';
    END IF;
    IF p_require_ready = 1 AND v_status <> 'READY' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MEDIA_NOT_READY: upload or transcoding not finished';
    END IF;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_rev_bi;
CREATE TRIGGER trg_rev_bi BEFORE INSERT ON content_revisions FOR EACH ROW
BEGIN
  DECLARE v_type VARCHAR(16) DEFAULT NULL;
  DECLARE v_del DATETIME(3) DEFAULT NULL;
  SELECT node_type, deleted_at INTO v_type, v_del FROM content_nodes WHERE id = NEW.node_id;
  IF v_type <> 'LESSON' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_NODE_NOT_LESSON: only lessons have revisions';
  END IF;
  IF v_del IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_DELETED: restore the node before editing it';
  END IF;
  IF NEW.status <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_MUST_START_AS_DRAFT: publish with sp_publish_lesson';
  END IF;
  CALL sp_check_revision_media(IF(NEW.content_kind = 'TEXT', NULL, NEW.content_kind), NEW.media_asset_id, NEW.course_id, 0);
  SET NEW.revision_no = COALESCE((SELECT MAX(revision_no) FROM content_revisions WHERE node_id = NEW.node_id), 0) + 1;
  SET NEW.draft_guard = 1, NEW.published_guard = NULL;
  SET NEW.published_at = NULL, NEW.published_by_id = NULL, NEW.superseded_at = NULL;
END;

DROP TRIGGER IF EXISTS trg_rev_bu;
CREATE TRIGGER trg_rev_bu BEFORE UPDATE ON content_revisions FOR EACH ROW
BEGIN
  IF NEW.node_id <> OLD.node_id OR NEW.course_id <> OLD.course_id OR NEW.revision_no <> OLD.revision_no THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_IMMUTABLE: node and number never change';
  END IF;

  IF OLD.status = 'SUPERSEDED' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_IMMUTABLE: superseded revisions are history';
  END IF;

  IF OLD.status = 'PUBLISHED' THEN
    -- The only change allowed on a live revision: PUBLISHED → SUPERSEDED.
    IF NEW.status <> 'SUPERSEDED' OR NEW.title <> OLD.title OR NOT (NEW.body <=> OLD.body)
       OR NEW.content_kind <> OLD.content_kind OR NOT (NEW.media_asset_id <=> OLD.media_asset_id)
       OR NOT (NEW.estimated_minutes <=> OLD.estimated_minutes) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_IMMUTABLE: edit a new draft instead of the live revision';
    END IF;
    SET NEW.superseded_at = UTC_TIMESTAMP(3);
  END IF;

  IF OLD.status = 'DRAFT' THEN
    IF NEW.status = 'SUPERSEDED' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_INVALID_TRANSITION: a draft can only be published or deleted';
    END IF;
    IF NEW.status = 'PUBLISHED' THEN
      IF NEW.content_kind = 'TEXT' AND NEW.body IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_EMPTY: a text lesson needs a body';
      END IF;
      CALL sp_check_revision_media(IF(NEW.content_kind = 'TEXT', NULL, NEW.content_kind), NEW.media_asset_id, NEW.course_id, 1);
      SET NEW.published_at = UTC_TIMESTAMP(3);
      SET NEW.published_by_id = COALESCE(NEW.published_by_id, LEFT(@app_actor_id, 36));
    ELSEIF NOT (NEW.media_asset_id <=> OLD.media_asset_id) OR NEW.content_kind <> OLD.content_kind THEN
      CALL sp_check_revision_media(IF(NEW.content_kind = 'TEXT', NULL, NEW.content_kind), NEW.media_asset_id, NEW.course_id, 0);
    END IF;
  END IF;

  SET NEW.draft_guard     = IF(NEW.status = 'DRAFT', 1, NULL);
  SET NEW.published_guard = IF(NEW.status = 'PUBLISHED', 1, NULL);
END;

DROP TRIGGER IF EXISTS trg_rev_bd;
CREATE TRIGGER trg_rev_bd BEFORE DELETE ON content_revisions FOR EACH ROW
BEGIN
  IF OLD.status <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_DELETE_FORBIDDEN: only drafts can be discarded';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_rev_att_bi;
CREATE TRIGGER trg_rev_att_bi BEFORE INSERT ON content_revision_attachments FOR EACH ROW
BEGIN
  DECLARE v_status VARCHAR(16) DEFAULT NULL;
  DECLARE v_course CHAR(36) DEFAULT NULL;
  SELECT status, course_id INTO v_status, v_course FROM content_revisions WHERE id = NEW.revision_id;
  IF v_status <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_IMMUTABLE: attach files to a draft';
  END IF;
  CALL sp_check_revision_media(NULL, NEW.media_asset_id, v_course, 0);
END;

DROP TRIGGER IF EXISTS trg_rev_att_bu;
CREATE TRIGGER trg_rev_att_bu BEFORE UPDATE ON content_revision_attachments FOR EACH ROW
BEGIN
  IF (SELECT status FROM content_revisions WHERE id = OLD.revision_id) <> 'DRAFT'
     OR NEW.revision_id <> OLD.revision_id OR NEW.media_asset_id <> OLD.media_asset_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_IMMUTABLE: attachments of a live revision are fixed';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_rev_att_bd;
CREATE TRIGGER trg_rev_att_bd BEFORE DELETE ON content_revision_attachments FOR EACH ROW
BEGIN
  IF (SELECT status FROM content_revisions WHERE id = OLD.revision_id) <> 'DRAFT' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVISION_IMMUTABLE: attachments of a live revision are fixed';
  END IF;
END;

-- ===== quizzes ===============================================================

DROP TRIGGER IF EXISTS trg_quiz_bi;
CREATE TRIGGER trg_quiz_bi BEFORE INSERT ON quizzes FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM content_nodes WHERE id = NEW.node_id AND node_type = 'QUIZ') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_NODE_REQUIRED: quiz settings belong to a QUIZ node';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_quiz_bu;
CREATE TRIGGER trg_quiz_bu BEFORE UPDATE ON quizzes FOR EACH ROW
BEGIN
  IF NEW.node_id <> OLD.node_id OR NEW.course_id <> OLD.course_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_IMMUTABLE: node and course never change';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_qq_bi;
CREATE TRIGGER trg_qq_bi BEFORE INSERT ON quiz_questions FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM quizzes q JOIN content_nodes n ON n.id = q.node_id
              WHERE q.id = NEW.quiz_id AND n.deleted_at IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_DELETED: restore the quiz before editing it';
  END IF;
  IF NEW.media_asset_id IS NOT NULL THEN
    CALL sp_check_revision_media('IMAGE', NEW.media_asset_id,
                                 (SELECT course_id FROM quizzes WHERE id = NEW.quiz_id), 0);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_qq_bd;
CREATE TRIGGER trg_qq_bd BEFORE DELETE ON quiz_questions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUESTION_DELETE_FORBIDDEN: set deleted_at (past attempts reference it)';

DROP TRIGGER IF EXISTS trg_qo_bd;
CREATE TRIGGER trg_qo_bd BEFORE DELETE ON quiz_options FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'OPTION_DELETE_FORBIDDEN: set deleted_at (past attempts reference it)';

-- ===== quiz_attempts =========================================================

DROP TRIGGER IF EXISTS trg_qa_bi;
CREATE TRIGGER trg_qa_bi BEFORE INSERT ON quiz_attempts FOR EACH ROW
BEGIN
  DECLARE v_course CHAR(36) DEFAULT NULL;
  DECLARE v_node CHAR(36) DEFAULT NULL;
  DECLARE v_max INT DEFAULT NULL;
  DECLARE v_version INT DEFAULT NULL;
  SELECT course_id, node_id, max_attempts, version INTO v_course, v_node, v_max, v_version
    FROM quizzes WHERE id = NEW.quiz_id;
  IF NOT (v_course <=> NEW.course_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_COURSE_MISMATCH: course_id must be the quiz course';
  END IF;
  IF NEW.status <> 'IN_PROGRESS' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: an attempt starts IN_PROGRESS';
  END IF;
  IF NEW.is_teacher_preview = 1 THEN
    IF NOT EXISTS (SELECT 1 FROM course_teachers WHERE course_id = NEW.course_id AND user_id = NEW.user_id AND status = 'ACTIVE')
       AND fn_is_platform_admin(NEW.user_id) = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_ACCESS_DENIED: preview is for course teachers';
    END IF;
  ELSE
    IF fn_can_access_node(NEW.user_id, v_node) <> 'OK' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_ACCESS_DENIED: not enrolled, or quiz not available';
    END IF;
    IF v_max IS NOT NULL AND (SELECT COUNT(*) FROM quiz_attempts WHERE quiz_id = NEW.quiz_id AND user_id = NEW.user_id
                                AND status <> 'ABANDONED' AND is_teacher_preview = 0) >= v_max THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUIZ_ATTEMPTS_EXHAUSTED: no attempts left';
    END IF;
  END IF;
  SET NEW.attempt_no = COALESCE((SELECT MAX(attempt_no) FROM quiz_attempts
                                  WHERE quiz_id = NEW.quiz_id AND user_id = NEW.user_id), 0) + 1;
  SET NEW.quiz_version = v_version;
  SET NEW.in_progress_guard = 1;
  SET NEW.submitted_at = NULL;
END;

DROP TRIGGER IF EXISTS trg_qa_bu;
CREATE TRIGGER trg_qa_bu BEFORE UPDATE ON quiz_attempts FOR EACH ROW
BEGIN
  IF OLD.status <> 'IN_PROGRESS' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ATTEMPT_FINAL: submitted or abandoned attempts never change';
  END IF;
  IF NEW.quiz_id <> OLD.quiz_id OR NEW.user_id <> OLD.user_id OR NEW.course_id <> OLD.course_id
     OR NEW.attempt_no <> OLD.attempt_no OR NEW.quiz_version <> OLD.quiz_version
     OR NEW.is_teacher_preview <> OLD.is_teacher_preview OR NOT (NEW.questions_snapshot <=> OLD.questions_snapshot) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ATTEMPT_IMMUTABLE: only status and score change';
  END IF;
  IF NEW.status = 'SUBMITTED' THEN
    SET NEW.submitted_at = UTC_TIMESTAMP(3);
  END IF;
  SET NEW.in_progress_guard = IF(NEW.status = 'IN_PROGRESS', 1, NULL);
END;

DROP TRIGGER IF EXISTS trg_qa_bd;
CREATE TRIGGER trg_qa_bd BEFORE DELETE ON quiz_attempts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ATTEMPT_DELETE_FORBIDDEN: attempts are history';

DROP PROCEDURE IF EXISTS sp_check_answer;
CREATE PROCEDURE sp_check_answer(IN p_attempt CHAR(36), IN p_question CHAR(36))
BEGIN
  DECLARE v_status VARCHAR(16) DEFAULT NULL;
  DECLARE v_quiz CHAR(36) DEFAULT NULL;
  SELECT status, quiz_id INTO v_status, v_quiz FROM quiz_attempts WHERE id = p_attempt;
  IF v_status <> 'IN_PROGRESS' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ATTEMPT_FINAL: grade answers before submitting the attempt';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM quiz_questions WHERE id = p_question AND quiz_id = v_quiz) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QUESTION_NOT_IN_QUIZ: question belongs to another quiz';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_qaa_bi;
CREATE TRIGGER trg_qaa_bi BEFORE INSERT ON quiz_attempt_answers FOR EACH ROW
BEGIN
  CALL sp_check_answer(NEW.attempt_id, NEW.question_id);
  IF JSON_TYPE(NEW.selected_option_ids) <> 'ARRAY' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_ANSWER: selected_option_ids must be a JSON array';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_qaa_bu;
CREATE TRIGGER trg_qaa_bu BEFORE UPDATE ON quiz_attempt_answers FOR EACH ROW
BEGIN
  CALL sp_check_answer(OLD.attempt_id, NEW.question_id);
  IF NEW.attempt_id <> OLD.attempt_id OR NEW.question_id <> OLD.question_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ATTEMPT_IMMUTABLE: answer keys never change';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_qaa_bd;
CREATE TRIGGER trg_qaa_bd BEFORE DELETE ON quiz_attempt_answers FOR EACH ROW
BEGIN
  CALL sp_check_answer(OLD.attempt_id, OLD.question_id);
END;

-- ===== enrollments ===========================================================

DROP PROCEDURE IF EXISTS sp_check_enrollment_grant;
-- X-02 and A-04: why may this student have access?
CREATE PROCEDURE sp_check_enrollment_grant(IN p_user CHAR(36), IN p_course CHAR(36), IN p_source VARCHAR(16),
                                           IN p_order CHAR(36), IN p_granted_by CHAR(36))
BEGIN
  IF p_source = 'PURCHASE' THEN
    IF NOT EXISTS (SELECT 1 FROM orders WHERE id = p_order AND user_id = p_user AND course_id = p_course
                      AND status IN ('PAID', 'PARTIALLY_REFUNDED')) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PURCHASE_NOT_PAID: access needs a paid order for this course';
    END IF;
  ELSEIF p_source = 'MANUAL_GRANT' THEN
    IF fn_is_platform_admin(p_granted_by) = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'GRANT_FORBIDDEN: only a platform admin grants access manually';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND status = 'ACTIVE') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'USER_NOT_ACTIVE: user is suspended or deactivated';
    END IF;
  ELSEIF p_source = 'FREE' THEN
    IF NOT EXISTS (SELECT 1 FROM courses WHERE id = p_course AND price = 0
                      AND status = 'PUBLISHED' AND deleted_at IS NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_NOT_FREE: course is not a published free course';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND status = 'ACTIVE') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'USER_NOT_ACTIVE: user is suspended or deactivated';
    END IF;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_enr_bi;
CREATE TRIGGER trg_enr_bi BEFORE INSERT ON enrollments FOR EACH ROW
BEGIN
  IF NEW.status <> 'ACTIVE' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: an enrollment starts ACTIVE';
  END IF;
  CALL sp_check_enrollment_grant(NEW.user_id, NEW.course_id, NEW.source, NEW.order_id, NEW.granted_by_id);
  IF NEW.last_node_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM content_nodes WHERE id = NEW.last_node_id AND course_id = NEW.course_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_COURSE_MISMATCH: resume node is in another course';
  END IF;
  SET NEW.granted_at = UTC_TIMESTAMP(3);
END;

DROP TRIGGER IF EXISTS trg_enr_bu;
CREATE TRIGGER trg_enr_bu BEFORE UPDATE ON enrollments FOR EACH ROW
BEGIN
  IF NEW.user_id <> OLD.user_id OR NEW.course_id <> OLD.course_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ENROLLMENT_IMMUTABLE: user and course never change';
  END IF;
  IF NEW.status = 'ACTIVE' AND (OLD.status <> 'ACTIVE' OR NEW.source <> OLD.source
       OR NOT (NEW.order_id <=> OLD.order_id) OR NOT (NEW.granted_by_id <=> OLD.granted_by_id)) THEN
    CALL sp_check_enrollment_grant(NEW.user_id, NEW.course_id, NEW.source, NEW.order_id, NEW.granted_by_id);
    IF OLD.status = 'REVOKED' THEN
      SET NEW.revoked_at = NULL, NEW.revoked_by_id = NULL, NEW.revoke_reason = NULL;
      SET NEW.granted_at = UTC_TIMESTAMP(3);
    END IF;
  END IF;
  IF NEW.status = 'REVOKED' AND OLD.status = 'ACTIVE' THEN
    SET NEW.revoked_at = COALESCE(NEW.revoked_at, UTC_TIMESTAMP(3));
    SET NEW.revoked_by_id = COALESCE(NEW.revoked_by_id, LEFT(@app_actor_id, 36));
  END IF;
  IF NOT (NEW.last_node_id <=> OLD.last_node_id) AND NEW.last_node_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM content_nodes WHERE id = NEW.last_node_id AND course_id = NEW.course_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_COURSE_MISMATCH: resume node is in another course';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_enr_bd;
CREATE TRIGGER trg_enr_bd BEFORE DELETE ON enrollments FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ENROLLMENT_DELETE_FORBIDDEN: set status = REVOKED';

-- ===== lesson_progress =======================================================

DROP TRIGGER IF EXISTS trg_lp_bi;
CREATE TRIGGER trg_lp_bi BEFORE INSERT ON lesson_progress FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM content_nodes WHERE id = NEW.node_id AND node_type = 'LESSON') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PROGRESS_NODE_NOT_LESSON: progress is tracked on lessons';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM enrollments WHERE user_id = NEW.user_id AND course_id = NEW.course_id AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NOT_ENROLLED: progress needs an active enrollment';
  END IF;
  IF NEW.status = 'COMPLETED' THEN
    SET NEW.completed_at = COALESCE(NEW.completed_at, UTC_TIMESTAMP(3));
  ELSE
    SET NEW.completed_at = NULL;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_lp_bu;
CREATE TRIGGER trg_lp_bu BEFORE UPDATE ON lesson_progress FOR EACH ROW
BEGIN
  IF NEW.user_id <> OLD.user_id OR NEW.node_id <> OLD.node_id OR NEW.course_id <> OLD.course_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PROGRESS_IMMUTABLE: user and lesson never change';
  END IF;
  -- Beacons can arrive out of order: counters only grow.
  SET NEW.time_spent_seconds = GREATEST(NEW.time_spent_seconds, OLD.time_spent_seconds);
  SET NEW.last_viewed_at = GREATEST(NEW.last_viewed_at, OLD.last_viewed_at);
  IF NEW.status = 'COMPLETED' AND OLD.status <> 'COMPLETED' THEN
    SET NEW.completed_at = UTC_TIMESTAMP(3);
  ELSEIF NEW.status <> 'COMPLETED' THEN
    SET NEW.completed_at = NULL;
  END IF;
END;

DROP PROCEDURE IF EXISTS sp_mark_course_completion;
CREATE PROCEDURE sp_mark_course_completion(IN p_user CHAR(36), IN p_course CHAR(36))
BEGIN
  IF fn_course_progress(p_user, p_course) >= 100 THEN
    UPDATE enrollments SET completed_at = UTC_TIMESTAMP(3), updated_at = UTC_TIMESTAMP(3)
     WHERE user_id = p_user AND course_id = p_course AND completed_at IS NULL;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_lp_ai;
CREATE TRIGGER trg_lp_ai AFTER INSERT ON lesson_progress FOR EACH ROW
BEGIN
  IF NEW.status = 'COMPLETED' THEN
    CALL sp_mark_course_completion(NEW.user_id, NEW.course_id);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_lp_au;
CREATE TRIGGER trg_lp_au AFTER UPDATE ON lesson_progress FOR EACH ROW
BEGIN
  IF NEW.status = 'COMPLETED' AND OLD.status <> 'COMPLETED' THEN
    CALL sp_mark_course_completion(NEW.user_id, NEW.course_id);
  END IF;
END;

-- ===== coupons ===============================================================

DROP TRIGGER IF EXISTS trg_coupons_bi;
CREATE TRIGGER trg_coupons_bi BEFORE INSERT ON coupons FOR EACH ROW
BEGIN
  SET NEW.code_normalized = UPPER(TRIM(NEW.code));
  SET NEW.active_redemptions = 0;
  SET NEW.alive_guard = IF(NEW.deleted_at IS NULL, 1, NULL);
  IF NEW.course_id IS NULL THEN
    IF fn_is_platform_admin(NEW.created_by_id) = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_FORBIDDEN: platform-wide coupons are for the platform admin';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM courses WHERE id = NEW.course_id AND deleted_at IS NOT NULL) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_DELETED: course is deleted';
    END IF;
    -- CA-03 / A-06: the course admin or a platform admin.
    IF NOT EXISTS (SELECT 1 FROM courses WHERE id = NEW.course_id AND course_admin_id = NEW.created_by_id)
       AND fn_is_platform_admin(NEW.created_by_id) = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_FORBIDDEN: only the course admin or a platform admin';
    END IF;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_coupons_bu;
CREATE TRIGGER trg_coupons_bu BEFORE UPDATE ON coupons FOR EACH ROW
BEGIN
  SET NEW.code_normalized = UPPER(TRIM(NEW.code));
  IF NOT (NEW.course_id <=> OLD.course_id) OR NEW.created_by_id <> OLD.created_by_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_IMMUTABLE: course and creator never change';
  END IF;
  -- Once anyone used it, the deal itself is frozen (orders snapshot it anyway).
  IF (NEW.code_normalized <> OLD.code_normalized OR NEW.discount_type <> OLD.discount_type
      OR NEW.discount_value <> OLD.discount_value OR NOT (NEW.max_discount_amount <=> OLD.max_discount_amount))
     AND EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_id = OLD.id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_IN_USE: create a new coupon instead of changing a used one';
  END IF;
  IF NOT (NEW.max_redemptions <=> OLD.max_redemptions) AND NEW.max_redemptions IS NOT NULL
     AND NEW.max_redemptions < NEW.active_redemptions THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_LIMIT_BELOW_USAGE: limit lower than current uses';
  END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    SET NEW.is_active = 0, NEW.deleted_by_id = COALESCE(NEW.deleted_by_id, LEFT(@app_actor_id, 36));
  END IF;
  SET NEW.alive_guard = IF(NEW.deleted_at IS NULL, 1, NULL);
END;

DROP TRIGGER IF EXISTS trg_coupons_bd;
CREATE TRIGGER trg_coupons_bd BEFORE DELETE ON coupons FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_id = OLD.id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_IN_USE: soft-delete a coupon that was used';
  END IF;
END;

-- ===== coupon_redemptions ====================================================

DROP TRIGGER IF EXISTS trg_cr_bi;
CREATE TRIGGER trg_cr_bi BEFORE INSERT ON coupon_redemptions FOR EACH ROW
BEGIN
  IF NEW.status NOT IN ('RESERVED', 'REDEEMED') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: a redemption starts RESERVED or REDEEMED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND user_id = NEW.user_id AND coupon_id = NEW.coupon_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REDEMPTION_ORDER_MISMATCH: order, user and coupon must match';
  END IF;
  SET NEW.reserved_at = UTC_TIMESTAMP(3);
  SET NEW.redeemed_at = IF(NEW.status = 'REDEEMED', UTC_TIMESTAMP(3), NULL);
END;

DROP TRIGGER IF EXISTS trg_cr_ai;
CREATE TRIGGER trg_cr_ai AFTER INSERT ON coupon_redemptions FOR EACH ROW
BEGIN
  DECLARE v_limit INT DEFAULT 1;
  DECLARE v_used INT DEFAULT 0;
  -- The UPDATE takes the coupon row lock and reads the latest committed counter,
  -- so two buyers racing for the last use are serialised; the loser gets 0 rows.
  UPDATE coupons SET active_redemptions = active_redemptions + 1
   WHERE id = NEW.coupon_id AND (max_redemptions IS NULL OR active_redemptions < max_redemptions);
  IF ROW_COUNT() = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_EXHAUSTED: coupon has no uses left';
  END IF;
  -- Per-user limit, counted with a locking read (latest committed rows).
  SET v_limit = (SELECT per_user_limit FROM coupons WHERE id = NEW.coupon_id);
  SELECT COUNT(*) INTO v_used FROM coupon_redemptions
   WHERE coupon_id = NEW.coupon_id AND user_id = NEW.user_id AND status IN ('RESERVED', 'REDEEMED')
   FOR SHARE;
  IF v_used > v_limit THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_ALREADY_USED: you already used this coupon';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_cr_bu;
CREATE TRIGGER trg_cr_bu BEFORE UPDATE ON coupon_redemptions FOR EACH ROW
BEGIN
  IF NEW.coupon_id <> OLD.coupon_id OR NEW.order_id <> OLD.order_id OR NEW.user_id <> OLD.user_id
     OR NEW.discount_amount <> OLD.discount_amount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REDEMPTION_IMMUTABLE: only the status changes';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'RESERVED' AND NEW.status IN ('REDEEMED', 'RELEASED'))
    OR (OLD.status = 'RELEASED' AND NEW.status = 'REDEEMED')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REDEMPTION_INVALID_TRANSITION: status change not allowed';
  END IF;
  IF NEW.status = 'REDEEMED' AND OLD.status <> 'REDEEMED' THEN
    SET NEW.redeemed_at = UTC_TIMESTAMP(3);
  END IF;
  IF NEW.status = 'RELEASED' AND OLD.status <> 'RELEASED' THEN
    SET NEW.released_at = UTC_TIMESTAMP(3);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_cr_au;
CREATE TRIGGER trg_cr_au AFTER UPDATE ON coupon_redemptions FOR EACH ROW
BEGIN
  IF OLD.status = 'RESERVED' AND NEW.status = 'RELEASED' THEN
    UPDATE coupons SET active_redemptions = active_redemptions - 1 WHERE id = NEW.coupon_id;
  ELSEIF OLD.status = 'RELEASED' AND NEW.status = 'REDEEMED' THEN
    -- Late payment for an expired order: money is never refused, so the
    -- counter may pass the limit here.
    UPDATE coupons SET active_redemptions = active_redemptions + 1 WHERE id = NEW.coupon_id;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_cr_bd;
CREATE TRIGGER trg_cr_bd BEFORE DELETE ON coupon_redemptions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REDEMPTION_DELETE_FORBIDDEN: redemptions are financial history';

-- ===== orders ================================================================

DROP TRIGGER IF EXISTS trg_orders_bi;
CREATE TRIGGER trg_orders_bi BEFORE INSERT ON orders FOR EACH ROW
BEGIN
  DECLARE v_price DECIMAL(12,2) DEFAULT NULL;
  DECLARE v_title VARCHAR(255) DEFAULT NULL;
  DECLARE v_cstatus VARCHAR(16) DEFAULT NULL;
  DECLARE v_cdeleted DATETIME(3) DEFAULT NULL;
  DECLARE v_coupon CHAR(36) DEFAULT NULL;
  DECLARE v_c_course CHAR(36) DEFAULT NULL;
  DECLARE v_c_type VARCHAR(16) DEFAULT NULL;
  DECLARE v_c_value DECIMAL(12,2) DEFAULT NULL;
  DECLARE v_c_cap DECIMAL(12,2) DEFAULT NULL;
  DECLARE v_c_min DECIMAL(12,2) DEFAULT NULL;
  DECLARE v_c_active TINYINT DEFAULT NULL;
  DECLARE v_c_start DATETIME(3) DEFAULT NULL;
  DECLARE v_c_end DATETIME(3) DEFAULT NULL;
  DECLARE v_c_code VARCHAR(40) DEFAULT NULL;
  DECLARE v_seq INT DEFAULT 0;
  DECLARE v_discount DECIMAL(12,2) DEFAULT 0;
  DECLARE v_year INT;
  DECLARE v_now DATETIME(3) DEFAULT UTC_TIMESTAMP(3);

  IF NEW.status <> 'PENDING' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: an order starts PENDING';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'USER_NOT_ACTIVE: user is suspended or deactivated';
  END IF;
  IF EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND email_verified_at IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'EMAIL_NOT_VERIFIED: verify your email before buying';
  END IF;

  SELECT price, title, status, deleted_at INTO v_price, v_title, v_cstatus, v_cdeleted
    FROM courses WHERE id = NEW.course_id;
  IF v_cstatus IS NULL OR v_cstatus <> 'PUBLISHED' OR v_cdeleted IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COURSE_NOT_PURCHASABLE: course is not on sale';
  END IF;
  IF EXISTS (SELECT 1 FROM enrollments WHERE user_id = NEW.user_id AND course_id = NEW.course_id AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ALREADY_ENROLLED: you already have this course';
  END IF;
  IF EXISTS (SELECT 1 FROM course_teachers WHERE user_id = NEW.user_id AND course_id = NEW.course_id AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'OWN_COURSE: teachers already have access to their course';
  END IF;

  -- The client sends the price it showed; a stale page fails instead of charging a different amount.
  IF NEW.list_price <> v_price THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PRICE_MISMATCH: the course price changed, reload the page';
  END IF;
  SET NEW.course_title = v_title, NEW.currency = 'BDT';

  -- Coupon: resolved from the typed code, validated, discount recomputed here.
  IF NEW.coupon_code IS NOT NULL OR NEW.coupon_id IS NOT NULL THEN
    IF NEW.coupon_code IS NOT NULL THEN
      SET NEW.coupon_code = UPPER(TRIM(NEW.coupon_code));
      SET v_coupon = (SELECT id FROM coupons WHERE code_normalized = NEW.coupon_code AND deleted_at IS NULL);
      IF v_coupon IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_NOT_FOUND: no such coupon';
      END IF;
      IF NEW.coupon_id IS NOT NULL AND NEW.coupon_id <> v_coupon THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_MISMATCH: coupon_id and coupon_code disagree';
      END IF;
      SET NEW.coupon_id = v_coupon;
    END IF;
    SELECT course_id, discount_type, discount_value, max_discount_amount, min_order_amount, is_active, starts_at, ends_at, code_normalized
      INTO v_c_course, v_c_type, v_c_value, v_c_cap, v_c_min, v_c_active, v_c_start, v_c_end, v_c_code
      FROM coupons WHERE id = NEW.coupon_id AND deleted_at IS NULL;
    IF v_c_type IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_NOT_FOUND: no such coupon';
    END IF;
    SET NEW.coupon_code = v_c_code;
    IF v_c_active = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_INACTIVE: coupon is switched off';
    END IF;
    IF v_c_start IS NOT NULL AND v_now < v_c_start THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_NOT_STARTED: coupon is not valid yet';
    END IF;
    IF v_c_end IS NOT NULL AND v_now >= v_c_end THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_EXPIRED: coupon has expired';
    END IF;
    IF v_c_course IS NOT NULL AND v_c_course <> NEW.course_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_NOT_FOR_COURSE: coupon is for another course';
    END IF;
    IF v_c_min IS NOT NULL AND v_price < v_c_min THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_MIN_ORDER: order is below the coupon minimum';
    END IF;
    IF v_c_type = 'PERCENT' THEN
      SET v_discount = ROUND(v_price * v_c_value / 100, 2);
      IF v_c_cap IS NOT NULL THEN SET v_discount = LEAST(v_discount, v_c_cap); END IF;
    ELSE
      SET v_discount = v_c_value;
    END IF;
    SET v_discount = LEAST(v_discount, v_price);
    IF v_discount <= 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'COUPON_NO_DISCOUNT: coupon gives no discount on this course';
    END IF;
  END IF;
  SET NEW.discount_amount = v_discount;

  IF NEW.total_amount <> v_price - v_discount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TOTAL_MISMATCH: total differs from price minus discount';
  END IF;
  IF NEW.total_amount > 0 AND NEW.total_amount < fn_setting_num('gateway_min_amount', 10) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_TOTAL_BELOW_GATEWAY_MIN: SSLCommerz cannot charge this little';
  END IF;
  IF NEW.total_amount > fn_setting_num('gateway_max_amount', 500000) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_TOTAL_ABOVE_GATEWAY_MAX: amount above the gateway limit';
  END IF;

  SET NEW.refunded_amount = 0, NEW.paid_at = NULL, NEW.cancelled_at = NULL, NEW.expired_at = NULL;
  SET NEW.expires_at = v_now + INTERVAL CAST(ROUND(fn_setting_num('order_ttl_minutes', 60) * 60) AS UNSIGNED) SECOND;
  SET NEW.pending_guard = 1;

  -- ORD-<year in Asia/Dhaka (UTC+6, no DST)>-<counter>. The counter row is
  -- locked until commit and rolls back with the order, so numbers have no gaps.
  SET v_year = YEAR(v_now + INTERVAL 6 HOUR);
  INSERT INTO order_number_counters (`year`, `last_value`) VALUES (v_year, 0)
    ON DUPLICATE KEY UPDATE `last_value` = `last_value`;
  UPDATE order_number_counters SET `last_value` = `last_value` + 1 WHERE `year` = v_year;
  SET v_seq = (SELECT `last_value` FROM order_number_counters WHERE `year` = v_year);
  SET NEW.order_no = CONCAT('ORD-', v_year, '-', LPAD(v_seq, 6, '0'));

  -- 100 % coupon or free course: nothing to charge, the order is paid at once.
  IF NEW.total_amount = 0 THEN
    SET NEW.status = 'PAID', NEW.paid_at = v_now, NEW.pending_guard = NULL;
  END IF;
END;

DROP PROCEDURE IF EXISTS sp_on_order_paid;
-- Side effects of PENDING/EXPIRED/CANCELLED → PAID, all in the payer's transaction.
CREATE PROCEDURE sp_on_order_paid(IN p_order CHAR(36), IN p_order_no VARCHAR(20), IN p_user CHAR(36),
                                  IN p_course CHAR(36), IN p_total DECIMAL(12,2), IN p_paid_at DATETIME(3))
BEGIN
  DECLARE v_now DATETIME(3) DEFAULT UTC_TIMESTAMP(3);

  UPDATE coupon_redemptions SET status = 'REDEEMED'
   WHERE order_id = p_order AND status IN ('RESERVED', 'RELEASED');

  -- X-02: access only after server-side confirmation. Re-purchase after a refund
  -- reactivates the same row.
  INSERT INTO enrollments (id, user_id, course_id, status, source, order_id, granted_at, created_at, updated_at)
  VALUES (fn_uuid7(), p_user, p_course, 'ACTIVE', 'PURCHASE', p_order, v_now, v_now, v_now)
  ON DUPLICATE KEY UPDATE status = 'ACTIVE', source = 'PURCHASE', order_id = p_order,
                          granted_by_id = NULL, grant_reason = NULL, updated_at = v_now;

  -- Teacher shares in force at the moment of payment (decision #2).
  INSERT INTO teacher_earnings (id, teacher_id, course_id, order_id, entry_type, base_amount,
                                share_percent, amount, created_at)
  SELECT fn_uuid7(), s.teacher_id, p_course, p_order, 'SALE', p_total, s.share_percent,
         ROUND(p_total * s.share_percent / 100, 2), v_now
    FROM course_revenue_shares s
   WHERE s.course_id = p_course
     AND s.effective_from <= p_paid_at
     AND (s.effective_to IS NULL OR s.effective_to > p_paid_at)
     AND ROUND(p_total * s.share_percent / 100, 2) > 0;

  -- Receipt email (X-07) through the outbox: survives a Redis outage.
  INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, dedupe_key, status, available_at, created_at)
  VALUES ('order', p_order, 'ORDER_PAID',
          JSON_OBJECT('orderId', p_order, 'orderNo', p_order_no, 'userId', p_user,
                      'courseId', p_course, 'total', p_total),
          CONCAT('order_paid:', p_order), 'PENDING', v_now, v_now);
END;

DROP TRIGGER IF EXISTS trg_orders_ai;
CREATE TRIGGER trg_orders_ai AFTER INSERT ON orders FOR EACH ROW
BEGIN
  IF NEW.coupon_id IS NOT NULL THEN
    INSERT INTO coupon_redemptions (id, coupon_id, order_id, user_id, status, discount_amount, reserved_at)
    VALUES (fn_uuid7(), NEW.coupon_id, NEW.id, NEW.user_id,
            IF(NEW.status = 'PAID', 'REDEEMED', 'RESERVED'), NEW.discount_amount, UTC_TIMESTAMP(3));
  END IF;
  IF NEW.status = 'PAID' THEN
    CALL sp_on_order_paid(NEW.id, NEW.order_no, NEW.user_id, NEW.course_id, NEW.total_amount, NEW.paid_at);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_orders_bu;
CREATE TRIGGER trg_orders_bu BEFORE UPDATE ON orders FOR EACH ROW
BEGIN
  DECLARE v_refunded DECIMAL(12,2) DEFAULT 0;

  IF NEW.order_no <> OLD.order_no OR NEW.user_id <> OLD.user_id OR NEW.course_id <> OLD.course_id
     OR NEW.currency <> OLD.currency OR NEW.course_title <> OLD.course_title OR NEW.list_price <> OLD.list_price
     OR NEW.discount_amount <> OLD.discount_amount OR NEW.total_amount <> OLD.total_amount
     OR NOT (NEW.coupon_id <=> OLD.coupon_id) OR NOT (NEW.coupon_code <=> OLD.coupon_code)
     OR NEW.created_at <> OLD.created_at OR NEW.expires_at <> OLD.expires_at THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_IMMUTABLE: prices and parties are fixed at checkout';
  END IF;

  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('PAID', 'CANCELLED', 'EXPIRED'))
    OR (OLD.status IN ('CANCELLED', 'EXPIRED') AND NEW.status = 'PAID')
    OR (OLD.status = 'PAID' AND NEW.status IN ('PARTIALLY_REFUNDED', 'REFUNDED'))
    OR (OLD.status = 'PARTIALLY_REFUNDED' AND NEW.status = 'REFUNDED')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_INVALID_TRANSITION: status change not allowed';
  END IF;

  IF NEW.status = 'PAID' AND OLD.status <> 'PAID' THEN
    -- Only a validated payment of the full amount (or a zero total) pays an order.
    IF OLD.total_amount > 0 AND NOT EXISTS (SELECT 1 FROM payments WHERE order_id = OLD.id
                                               AND status = 'VALIDATED' AND validated_amount = OLD.total_amount) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_NOT_PAID: no validated payment for this order';
    END IF;
    SET NEW.paid_at = UTC_TIMESTAMP(3);
  END IF;
  IF NEW.status = 'EXPIRED' AND OLD.status <> 'EXPIRED' THEN
    IF UTC_TIMESTAMP(3) < OLD.expires_at THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_NOT_EXPIRED: expires_at not reached yet';
    END IF;
    SET NEW.expired_at = UTC_TIMESTAMP(3);
  END IF;
  IF NEW.status = 'CANCELLED' AND OLD.status <> 'CANCELLED' THEN
    SET NEW.cancelled_at = UTC_TIMESTAMP(3);
  END IF;

  -- refunded_amount always equals the completed refunds on the captured payment,
  -- and the refund status follows from it.
  IF NEW.refunded_amount <> OLD.refunded_amount OR NEW.status IN ('PARTIALLY_REFUNDED', 'REFUNDED') THEN
    SET v_refunded = COALESCE((SELECT SUM(r.amount) FROM refunds r JOIN payments p ON p.id = r.payment_id
                                WHERE r.order_id = OLD.id AND r.status = 'COMPLETED' AND p.status = 'VALIDATED'), 0);
    IF NEW.refunded_amount <> v_refunded THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_TOTAL_MISMATCH: refunded_amount must match completed refunds';
    END IF;
    IF (v_refunded = 0 AND NEW.status IN ('PARTIALLY_REFUNDED', 'REFUNDED'))
       OR (v_refunded > 0 AND v_refunded < OLD.total_amount AND NEW.status <> 'PARTIALLY_REFUNDED')
       OR (v_refunded > 0 AND v_refunded = OLD.total_amount AND NEW.status <> 'REFUNDED') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_REFUND_STATE_MISMATCH: status does not match refunded amount';
    END IF;
  END IF;

  SET NEW.pending_guard = IF(NEW.status = 'PENDING', 1, NULL);
END;

DROP TRIGGER IF EXISTS trg_orders_au;
CREATE TRIGGER trg_orders_au AFTER UPDATE ON orders FOR EACH ROW
BEGIN
  IF NEW.status = 'PAID' AND OLD.status <> 'PAID' THEN
    CALL sp_on_order_paid(NEW.id, NEW.order_no, NEW.user_id, NEW.course_id, NEW.total_amount, NEW.paid_at);
  END IF;
  -- Abandoned checkout gives the coupon use back.
  IF NEW.status IN ('EXPIRED', 'CANCELLED') AND OLD.status = 'PENDING' THEN
    UPDATE coupon_redemptions SET status = 'RELEASED' WHERE order_id = NEW.id AND status = 'RESERVED';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_orders_bd;
CREATE TRIGGER trg_orders_bd BEFORE DELETE ON orders FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_DELETE_FORBIDDEN: orders are financial records';

-- ===== transaction log (financial journal) ===================================

DROP PROCEDURE IF EXISTS sp_post_txn;
-- Idempotent posting: a txn_ref is written once; a retry is a no-op.
CREATE PROCEDURE sp_post_txn(IN p_ref VARCHAR(120), IN p_type VARCHAR(40),
                             IN p_debit VARCHAR(32), IN p_credit VARCHAR(32), IN p_teacher CHAR(36),
                             IN p_amount DECIMAL(12,2), IN p_order CHAR(36), IN p_payment CHAR(36),
                             IN p_refund CHAR(36), IN p_earning CHAR(36), IN p_payout CHAR(36),
                             IN p_course CHAR(36), IN p_student CHAR(36), IN p_memo VARCHAR(500))
BEGIN
  IF p_amount > 0 AND NOT EXISTS (SELECT 1 FROM transaction_logs WHERE txn_ref = p_ref) THEN
    INSERT INTO transaction_logs (txn_ref, txn_type, debit_account, credit_account, teacher_id, amount, currency,
                                  order_id, payment_id, refund_id, earning_id, payout_id, course_id, student_id,
                                  memo, actor_user_id, request_id, occurred_at)
    VALUES (p_ref, p_type, p_debit, p_credit, p_teacher, p_amount, 'BDT',
            p_order, p_payment, p_refund, p_earning, p_payout, p_course, p_student,
            p_memo, LEFT(@app_actor_id, 36), LEFT(@app_request_id, 64), UTC_TIMESTAMP(3));
  END IF;
END;

DROP TRIGGER IF EXISTS trg_tl_bu;
CREATE TRIGGER trg_tl_bu BEFORE UPDATE ON transaction_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER_APPEND_ONLY: post a reversing entry instead';

DROP TRIGGER IF EXISTS trg_tl_bd;
CREATE TRIGGER trg_tl_bd BEFORE DELETE ON transaction_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER_APPEND_ONLY: the transaction log is never deleted';

-- ===== payments ==============================================================

DROP TRIGGER IF EXISTS trg_pay_bi;
CREATE TRIGGER trg_pay_bi BEFORE INSERT ON payments FOR EACH ROW
BEGIN
  DECLARE v_status VARCHAR(24) DEFAULT NULL;
  DECLARE v_total DECIMAL(12,2) DEFAULT NULL;
  DECLARE v_expires DATETIME(3) DEFAULT NULL;
  -- Lock the order: concurrent "Pay" clicks start attempts one at a time.
  SELECT status, total_amount, expires_at INTO v_status, v_total, v_expires
    FROM orders WHERE id = NEW.order_id FOR UPDATE;
  IF v_status IS NULL OR v_status <> 'PENDING' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_NOT_PAYABLE: order is not pending';
  END IF;
  IF UTC_TIMESTAMP(3) >= v_expires THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ORDER_EXPIRED: start a new checkout';
  END IF;
  IF NEW.amount <> v_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYMENT_AMOUNT_MISMATCH: amount must equal the order total';
  END IF;
  IF NEW.status <> 'INITIATED' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: a payment starts INITIATED';
  END IF;
  IF (SELECT COUNT(*) FROM payments WHERE order_id = NEW.order_id) >= fn_setting_num('max_payment_attempts', 10) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYMENT_ATTEMPTS_EXCEEDED: too many attempts for this order';
  END IF;
  SET NEW.currency = 'BDT', NEW.validated_guard = NULL, NEW.initiated_at = UTC_TIMESTAMP(3);
END;

DROP TRIGGER IF EXISTS trg_pay_bu;
CREATE TRIGGER trg_pay_bu BEFORE UPDATE ON payments FOR EACH ROW
BEGIN
  DECLARE v_ostatus VARCHAR(24) DEFAULT NULL;
  DECLARE v_user CHAR(36) DEFAULT NULL;
  DECLARE v_course CHAR(36) DEFAULT NULL;

  IF NEW.order_id <> OLD.order_id OR NEW.tran_id <> OLD.tran_id OR NEW.amount <> OLD.amount OR NEW.currency <> OLD.currency THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYMENT_IMMUTABLE: order, tran_id and amount never change';
  END IF;

  -- Captured outcomes are final; only the review fields may change.
  IF OLD.status IN ('VALIDATED', 'DUPLICATE', 'REJECTED') THEN
    IF NEW.status <> OLD.status OR NOT (NEW.val_id <=> OLD.val_id)
       OR NOT (NEW.validated_amount <=> OLD.validated_amount) OR NOT (NEW.store_amount <=> OLD.store_amount)
       OR NOT (NEW.bank_tran_id <=> OLD.bank_tran_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYMENT_FINAL: a captured payment cannot change';
    END IF;
  END IF;

  IF NEW.status <> OLD.status AND NOT (
       (OLD.status IN ('INITIATED', 'PENDING') AND NEW.status IN ('PENDING', 'VALIDATED', 'FAILED', 'CANCELLED', 'EXPIRED', 'ON_HOLD'))
    OR (OLD.status IN ('FAILED', 'CANCELLED', 'EXPIRED') AND NEW.status IN ('VALIDATED', 'ON_HOLD'))
    OR (OLD.status = 'ON_HOLD' AND NEW.status IN ('VALIDATED', 'REJECTED', 'FAILED'))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYMENT_INVALID_TRANSITION: status change not allowed';
  END IF;

  IF NEW.status IN ('VALIDATED', 'ON_HOLD') AND OLD.status NOT IN ('VALIDATED', 'ON_HOLD', 'DUPLICATE', 'REJECTED') THEN
    IF NEW.val_id IS NULL OR NOT (NEW.validated_amount <=> NEW.amount) OR NOT (NEW.validated_currency <=> 'BDT') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYMENT_AMOUNT_MISMATCH: validated amount/currency differ from the order';
    END IF;
  END IF;

  -- Releasing or refusing a held payment is a human decision.
  IF OLD.status = 'ON_HOLD' AND NEW.status IN ('VALIDATED', 'REJECTED') AND NEW.reviewed_by_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVIEW_REQUIRED: set reviewed_by_id to release or refuse a held payment';
  END IF;

  IF NEW.status = 'VALIDATED' AND OLD.status <> 'VALIDATED' THEN
    -- SSLCommerz risk_level 1 never grants access without a human look.
    IF NEW.risk_level = 1 AND NEW.reviewed_by_id IS NULL THEN
      SET NEW.status = 'ON_HOLD', NEW.requires_review = 1;
    ELSE
      SELECT status, user_id, course_id INTO v_ostatus, v_user, v_course FROM orders WHERE id = OLD.order_id;
      -- Paid twice (two tabs), or paid an expired order after buying again:
      -- keep the money, flag it for refund, don't touch the order.
      IF v_ostatus IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED')
         OR EXISTS (SELECT 1 FROM payments WHERE order_id = OLD.order_id AND status = 'VALIDATED' AND id <> OLD.id)
         OR (v_ostatus IN ('EXPIRED', 'CANCELLED')
             AND EXISTS (SELECT 1 FROM enrollments WHERE user_id = v_user AND course_id = v_course AND status = 'ACTIVE')) THEN
        SET NEW.status = 'DUPLICATE', NEW.requires_review = 1;
      END IF;
    END IF;
  END IF;

  IF NEW.status IN ('VALIDATED', 'DUPLICATE', 'ON_HOLD') AND OLD.status NOT IN ('VALIDATED', 'DUPLICATE', 'ON_HOLD') THEN
    SET NEW.validated_at = UTC_TIMESTAMP(3);
  END IF;
  IF NEW.status IN ('VALIDATED', 'DUPLICATE', 'REJECTED') AND OLD.status = 'ON_HOLD' THEN
    SET NEW.validated_at = COALESCE(OLD.validated_at, UTC_TIMESTAMP(3));
    SET NEW.reviewed_at = COALESCE(NEW.reviewed_at, UTC_TIMESTAMP(3));
    -- A released payment that turned out to be a duplicate still needs a refund.
    SET NEW.requires_review = IF(NEW.status = 'VALIDATED', 0, 1);
  END IF;
  IF NEW.status IN ('FAILED', 'CANCELLED', 'EXPIRED') AND NEW.status <> OLD.status THEN
    SET NEW.failed_at = UTC_TIMESTAMP(3);
  END IF;
  SET NEW.validated_guard = IF(NEW.status = 'VALIDATED', 1, NULL);
END;

DROP TRIGGER IF EXISTS trg_pay_au;
CREATE TRIGGER trg_pay_au AFTER UPDATE ON payments FOR EACH ROW
BEGIN
  DECLARE v_user CHAR(36) DEFAULT NULL;
  DECLARE v_course CHAR(36) DEFAULT NULL;
  IF NEW.status <> OLD.status THEN
    SELECT user_id, course_id INTO v_user, v_course FROM orders WHERE id = NEW.order_id;
  END IF;

  IF NEW.status = 'VALIDATED' AND OLD.status <> 'VALIDATED' THEN
    CALL sp_post_txn(CONCAT('pay:', NEW.id, ':capture'), 'PAYMENT_CAPTURED', 'GATEWAY_RECEIVABLE', 'SALES_REVENUE',
                     NULL, NEW.amount, NEW.order_id, NEW.id, NULL, NULL, NULL, v_course, v_user, NEW.tran_id);
    IF NEW.store_amount IS NOT NULL AND NEW.store_amount < NEW.amount THEN
      CALL sp_post_txn(CONCAT('pay:', NEW.id, ':fee'), 'GATEWAY_FEE', 'GATEWAY_FEE_EXPENSE', 'GATEWAY_RECEIVABLE',
                       NULL, NEW.amount - NEW.store_amount, NEW.order_id, NEW.id, NULL, NULL, NULL, v_course, v_user, NEW.tran_id);
    END IF;
    -- The order trigger then grants access, redeems the coupon, credits teachers
    -- and queues the receipt (sp_on_order_paid).
    UPDATE orders SET status = 'PAID', updated_at = UTC_TIMESTAMP(3)
     WHERE id = NEW.order_id AND status IN ('PENDING', 'EXPIRED', 'CANCELLED');
  END IF;

  -- Money received but not applied to a sale (paid twice, or refused after
  -- review): owed back to the student until refunded.
  IF NEW.status IN ('DUPLICATE', 'REJECTED') AND OLD.status <> NEW.status THEN
    CALL sp_post_txn(CONCAT('pay:', NEW.id, ':unapplied'), 'UNAPPLIED_PAYMENT_CAPTURED', 'GATEWAY_RECEIVABLE', 'CUSTOMER_CREDIT',
                     NULL, NEW.amount, NEW.order_id, NEW.id, NULL, NULL, NULL, v_course, v_user, NEW.tran_id);
  END IF;

  IF NEW.status IN ('DUPLICATE', 'ON_HOLD') AND OLD.status <> NEW.status THEN
    INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, dedupe_key, status, available_at, created_at)
    VALUES ('payment', NEW.id, 'PAYMENT_NEEDS_REVIEW',
            JSON_OBJECT('paymentId', NEW.id, 'orderId', NEW.order_id, 'status', NEW.status, 'amount', NEW.amount),
            CONCAT('payment_review:', NEW.id, ':', NEW.status), 'PENDING', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));
  END IF;
END;

DROP TRIGGER IF EXISTS trg_pay_bd;
CREATE TRIGGER trg_pay_bd BEFORE DELETE ON payments FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYMENT_DELETE_FORBIDDEN: every attempt is kept (X-01)';

-- ===== refunds ===============================================================

DROP TRIGGER IF EXISTS trg_refund_bi;
CREATE TRIGGER trg_refund_bi BEFORE INSERT ON refunds FOR EACH ROW
BEGIN
  DECLARE v_pstatus VARCHAR(24) DEFAULT NULL;
  DECLARE v_porder CHAR(36) DEFAULT NULL;
  DECLARE v_pamount DECIMAL(12,2) DEFAULT NULL;
  DECLARE v_paid_at DATETIME(3) DEFAULT NULL;
  DECLARE v_lock CHAR(36) DEFAULT NULL;
  DECLARE v_open DECIMAL(12,2) DEFAULT 0;

  -- Serialise refunds of one order.
  SELECT id, paid_at INTO v_lock, v_paid_at FROM orders WHERE id = NEW.order_id FOR UPDATE;
  SELECT status, order_id, amount INTO v_pstatus, v_porder, v_pamount FROM payments WHERE id = NEW.payment_id;
  IF NOT (v_porder <=> NEW.order_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_PAYMENT_MISMATCH: payment belongs to another order';
  END IF;
  IF v_pstatus NOT IN ('VALIDATED', 'DUPLICATE', 'REJECTED') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_PAYMENT_NOT_CAPTURED: only captured money can be refunded';
  END IF;
  IF NEW.status <> 'REQUESTED' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: a refund starts REQUESTED';
  END IF;

  -- Open and completed refunds together never exceed what was paid.
  SELECT COALESCE(SUM(amount), 0) INTO v_open FROM refunds
   WHERE payment_id = NEW.payment_id AND status IN ('REQUESTED', 'PROCESSING', 'COMPLETED')
   FOR SHARE;
  IF v_open + NEW.amount > v_pamount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_EXCEEDS_PAID: refunds would exceed the amount paid';
  END IF;

  -- Decision #4: 7-day window for normal purchases; unapplied money is refundable any time.
  IF v_pstatus = 'VALIDATED' AND NEW.override_window = 0
     AND UTC_TIMESTAMP(3) > v_paid_at + INTERVAL CAST(fn_setting_num('refund_window_days', 7) AS UNSIGNED) DAY THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_WINDOW_CLOSED: past the refund window (override needs a reason)';
  END IF;

  SET NEW.currency = 'BDT', NEW.requested_at = UTC_TIMESTAMP(3), NEW.completed_at = NULL;
END;

DROP TRIGGER IF EXISTS trg_refund_bu;
CREATE TRIGGER trg_refund_bu BEFORE UPDATE ON refunds FOR EACH ROW
BEGIN
  IF NEW.order_id <> OLD.order_id OR NEW.payment_id <> OLD.payment_id OR NEW.amount <> OLD.amount
     OR NEW.method <> OLD.method OR NEW.currency <> OLD.currency OR NEW.requested_by_id <> OLD.requested_by_id
     OR NEW.override_window <> OLD.override_window OR NOT (NEW.override_reason <=> OLD.override_reason)
     OR NEW.revoke_access <> OLD.revoke_access OR NEW.reason <> OLD.reason THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_IMMUTABLE: cancel and create a new refund instead';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'REQUESTED' AND NEW.status IN ('PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'))
    OR (OLD.status = 'PROCESSING' AND NEW.status IN ('COMPLETED', 'FAILED'))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_INVALID_TRANSITION: status change not allowed';
  END IF;
  IF OLD.status IN ('COMPLETED', 'FAILED', 'CANCELLED') AND (NOT (NEW.gateway_refund_ref <=> OLD.gateway_refund_ref)
       OR NOT (NEW.external_reference <=> OLD.external_reference)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_IMMUTABLE: a finished refund cannot change';
  END IF;
  IF NEW.status = 'COMPLETED' AND OLD.status <> 'COMPLETED' THEN
    SET NEW.processed_by_id = COALESCE(NEW.processed_by_id, LEFT(@app_actor_id, 36));
    IF NEW.processed_by_id IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_ACTOR_REQUIRED: who completed the refund?';
    END IF;
    IF NEW.method = 'GATEWAY' AND NEW.gateway_refund_ref IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_REF_REQUIRED: gateway refund needs refund_ref_id';
    END IF;
    IF NEW.method = 'MANUAL' AND NEW.external_reference IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_REF_REQUIRED: manual refund needs the bKash / bank reference';
    END IF;
    SET NEW.completed_at = UTC_TIMESTAMP(3);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_refund_au;
CREATE TRIGGER trg_refund_au AFTER UPDATE ON refunds FOR EACH ROW
BEGIN
  DECLARE v_pstatus VARCHAR(24) DEFAULT NULL;
  DECLARE v_user CHAR(36) DEFAULT NULL;
  DECLARE v_course CHAR(36) DEFAULT NULL;
  DECLARE v_total DECIMAL(12,2) DEFAULT NULL;
  DECLARE v_refunded DECIMAL(12,2) DEFAULT 0;
  DECLARE v_cash VARCHAR(32);

  IF NEW.status = 'COMPLETED' AND OLD.status <> 'COMPLETED' THEN
    SET v_pstatus = (SELECT status FROM payments WHERE id = NEW.payment_id);
    SELECT user_id, course_id, total_amount INTO v_user, v_course, v_total FROM orders WHERE id = NEW.order_id;
    SET v_cash = IF(NEW.method = 'GATEWAY', 'GATEWAY_RECEIVABLE', 'CASH');

    IF v_pstatus IN ('DUPLICATE', 'REJECTED') THEN
      -- Unapplied money goes back; the order and access are untouched.
      CALL sp_post_txn(CONCAT('refund:', NEW.id), 'UNAPPLIED_PAYMENT_REFUNDED', 'CUSTOMER_CREDIT', v_cash,
                       NULL, NEW.amount, NEW.order_id, NEW.payment_id, NEW.id, NULL, NULL, v_course, v_user, NEW.reason);
    ELSE
      CALL sp_post_txn(CONCAT('refund:', NEW.id), 'REFUND_ISSUED', 'SALES_REVENUE', v_cash,
                       NULL, NEW.amount, NEW.order_id, NEW.payment_id, NEW.id, NULL, NULL, v_course, v_user, NEW.reason);

      SET v_refunded = COALESCE((SELECT SUM(r.amount) FROM refunds r JOIN payments p ON p.id = r.payment_id
                                  WHERE r.order_id = NEW.order_id AND r.status = 'COMPLETED' AND p.status = 'VALIDATED'), 0);
      UPDATE orders SET refunded_amount = v_refunded,
                        status = IF(v_refunded >= total_amount, 'REFUNDED', 'PARTIALLY_REFUNDED'),
                        updated_at = UTC_TIMESTAMP(3)
       WHERE id = NEW.order_id;

      -- Reverse teacher shares in proportion; the last refund reverses the exact
      -- remainder so rounding never leaves cents behind.
      INSERT INTO teacher_earnings (id, teacher_id, course_id, order_id, refund_id, entry_type,
                                    base_amount, share_percent, amount, created_at)
      SELECT fn_uuid7(), x.teacher_id, x.course_id, x.order_id, NEW.id, 'REVERSAL', NEW.amount, x.share_percent,
             -IF(v_refunded >= v_total, x.remaining, LEAST(x.remaining, ROUND(x.sale_amount * NEW.amount / v_total, 2))),
             UTC_TIMESTAMP(3)
        FROM (SELECT s.teacher_id, s.course_id, s.order_id, s.share_percent, s.amount AS sale_amount,
                     s.amount + COALESCE((SELECT SUM(r.amount) FROM teacher_earnings r
                                           WHERE r.order_id = s.order_id AND r.teacher_id = s.teacher_id
                                             AND r.entry_type = 'REVERSAL'), 0) AS remaining
                FROM teacher_earnings s
               WHERE s.order_id = NEW.order_id AND s.entry_type = 'SALE') x
       WHERE IF(v_refunded >= v_total, x.remaining, LEAST(x.remaining, ROUND(x.sale_amount * NEW.amount / v_total, 2))) > 0;

      IF NEW.revoke_access = 1 THEN
        UPDATE enrollments SET status = 'REVOKED', revoked_at = UTC_TIMESTAMP(3),
                               revoked_by_id = NEW.processed_by_id,
                               revoke_reason = CONCAT('Refund ', NEW.id), updated_at = UTC_TIMESTAMP(3)
         WHERE user_id = v_user AND course_id = v_course AND order_id = NEW.order_id AND status = 'ACTIVE';
      END IF;
    END IF;

    INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, dedupe_key, status, available_at, created_at)
    VALUES ('refund', NEW.id, 'REFUND_COMPLETED',
            JSON_OBJECT('refundId', NEW.id, 'orderId', NEW.order_id, 'userId', v_user, 'amount', NEW.amount),
            CONCAT('refund_completed:', NEW.id), 'PENDING', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3));
  END IF;
END;

DROP TRIGGER IF EXISTS trg_refund_bd;
CREATE TRIGGER trg_refund_bd BEFORE DELETE ON refunds FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REFUND_DELETE_FORBIDDEN: set status = CANCELLED';

-- ===== course_revenue_shares =================================================

DROP PROCEDURE IF EXISTS sp_check_revenue_share;
CREATE PROCEDURE sp_check_revenue_share(IN p_id CHAR(36), IN p_course CHAR(36), IN p_teacher CHAR(36),
                                        IN p_pct DECIMAL(5,2), IN p_from DATETIME(3), IN p_to DATETIME(3))
BEGIN
  DECLARE v_lock CHAR(36) DEFAULT NULL;
  DECLARE v_overlap INT DEFAULT 0;
  DECLARE v_sum DECIMAL(7,2) DEFAULT 0;
  -- Serialise share changes per course, then read the latest rows.
  SELECT id INTO v_lock FROM courses WHERE id = p_course FOR UPDATE;
  SELECT COUNT(*) INTO v_overlap FROM course_revenue_shares
   WHERE course_id = p_course AND teacher_id = p_teacher AND id <> p_id
     AND effective_from < COALESCE(p_to, '9999-12-31') AND COALESCE(effective_to, '9999-12-31') > p_from
   FOR SHARE;
  IF v_overlap > 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVENUE_SHARE_OVERLAP: close the current rate before adding a new one';
  END IF;
  -- Conservative: all rows overlapping this period, all teachers.
  SELECT COALESCE(SUM(share_percent), 0) INTO v_sum FROM course_revenue_shares
   WHERE course_id = p_course AND id <> p_id
     AND effective_from < COALESCE(p_to, '9999-12-31') AND COALESCE(effective_to, '9999-12-31') > p_from
   FOR SHARE;
  IF v_sum + p_pct > 100 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVENUE_SHARE_OVER_100: teacher shares would exceed 100 %';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_crs_bi;
CREATE TRIGGER trg_crs_bi BEFORE INSERT ON course_revenue_shares FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM course_teachers WHERE course_id = NEW.course_id AND user_id = NEW.teacher_id AND status = 'ACTIVE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVENUE_SHARE_NOT_A_TEACHER: add the teacher to the course first';
  END IF;
  CALL sp_check_revenue_share(NEW.id, NEW.course_id, NEW.teacher_id, NEW.share_percent, NEW.effective_from, NEW.effective_to);
END;

DROP TRIGGER IF EXISTS trg_crs_bu;
CREATE TRIGGER trg_crs_bu BEFORE UPDATE ON course_revenue_shares FOR EACH ROW
BEGIN
  IF NEW.course_id <> OLD.course_id OR NEW.teacher_id <> OLD.teacher_id
     OR NEW.share_percent <> OLD.share_percent OR NEW.effective_from <> OLD.effective_from THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVENUE_SHARE_IMMUTABLE: set effective_to and add a new rate';
  END IF;
  IF NOT (NEW.effective_to <=> OLD.effective_to) THEN
    CALL sp_check_revenue_share(OLD.id, OLD.course_id, OLD.teacher_id, OLD.share_percent, OLD.effective_from, NEW.effective_to);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_crs_bd;
CREATE TRIGGER trg_crs_bd BEFORE DELETE ON course_revenue_shares FOR EACH ROW
BEGIN
  IF OLD.effective_from <= UTC_TIMESTAMP(3) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'REVENUE_SHARE_DELETE_FORBIDDEN: a rate in force is history; set effective_to';
  END IF;
END;

-- ===== teacher_earnings ======================================================

DROP TRIGGER IF EXISTS trg_te_bi;
CREATE TRIGGER trg_te_bi BEFORE INSERT ON teacher_earnings FOR EACH ROW
BEGIN
  SET NEW.sale_guard = IF(NEW.entry_type = 'SALE', 1, NULL);
  IF NEW.entry_type = 'ADJUSTMENT' THEN
    SET NEW.created_by_id = COALESCE(NEW.created_by_id, LEFT(@app_actor_id, 36));
    IF fn_is_platform_admin(NEW.created_by_id) = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'EARNING_ADJUSTMENT_FORBIDDEN: only a platform admin adjusts earnings';
    END IF;
  END IF;
END;

DROP TRIGGER IF EXISTS trg_te_ai;
CREATE TRIGGER trg_te_ai AFTER INSERT ON teacher_earnings FOR EACH ROW
BEGIN
  IF NEW.amount > 0 THEN
    CALL sp_post_txn(CONCAT('earning:', NEW.id), IF(NEW.entry_type = 'SALE', 'TEACHER_EARNING', 'TEACHER_ADJUSTMENT'),
                     'TEACHER_SHARE_EXPENSE', 'TEACHER_PAYABLE', NEW.teacher_id, NEW.amount,
                     NEW.order_id, NULL, NEW.refund_id, NEW.id, NULL, NEW.course_id, NULL, NEW.note);
  ELSE
    CALL sp_post_txn(CONCAT('earning:', NEW.id), IF(NEW.entry_type = 'REVERSAL', 'TEACHER_EARNING_REVERSAL', 'TEACHER_ADJUSTMENT'),
                     'TEACHER_PAYABLE', 'TEACHER_SHARE_EXPENSE', NEW.teacher_id, -NEW.amount,
                     NEW.order_id, NULL, NEW.refund_id, NEW.id, NULL, NEW.course_id, NULL, NEW.note);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_te_bu;
CREATE TRIGGER trg_te_bu BEFORE UPDATE ON teacher_earnings FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'EARNINGS_IMMUTABLE: add an ADJUSTMENT row instead';

DROP TRIGGER IF EXISTS trg_te_bd;
CREATE TRIGGER trg_te_bd BEFORE DELETE ON teacher_earnings FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'EARNINGS_IMMUTABLE: add an ADJUSTMENT row instead';

-- ===== teacher_payouts =======================================================

DROP TRIGGER IF EXISTS trg_tp_bi;
CREATE TRIGGER trg_tp_bi BEFORE INSERT ON teacher_payouts FOR EACH ROW
BEGIN
  DECLARE v_lock CHAR(36) DEFAULT NULL;
  DECLARE v_earned DECIMAL(14,2) DEFAULT 0;
  DECLARE v_paid DECIMAL(14,2) DEFAULT 0;
  IF NEW.status <> 'PAID' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'INVALID_INSERT: record a payout once it is paid';
  END IF;
  SET NEW.recorded_by_id = COALESCE(NEW.recorded_by_id, LEFT(@app_actor_id, 36));
  IF fn_is_platform_admin(NEW.recorded_by_id) = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYOUT_FORBIDDEN: only a platform admin records payouts';
  END IF;
  -- Serialise payouts per teacher, then compare with the latest balance.
  SELECT id INTO v_lock FROM users WHERE id = NEW.teacher_id FOR UPDATE;
  SELECT COALESCE(SUM(amount), 0) INTO v_earned FROM teacher_earnings WHERE teacher_id = NEW.teacher_id FOR SHARE;
  SELECT COALESCE(SUM(amount), 0) INTO v_paid FROM teacher_payouts WHERE teacher_id = NEW.teacher_id AND status = 'PAID' FOR SHARE;
  IF NEW.amount > v_earned - v_paid THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYOUT_EXCEEDS_BALANCE: payout larger than the unpaid balance';
  END IF;
  SET NEW.currency = 'BDT', NEW.cancelled_at = NULL, NEW.cancelled_by_id = NULL, NEW.cancel_reason = NULL;
END;

DROP TRIGGER IF EXISTS trg_tp_ai;
CREATE TRIGGER trg_tp_ai AFTER INSERT ON teacher_payouts FOR EACH ROW
  CALL sp_post_txn(CONCAT('payout:', NEW.id), 'TEACHER_PAYOUT', 'TEACHER_PAYABLE', 'CASH', NEW.teacher_id,
                   NEW.amount, NULL, NULL, NULL, NULL, NEW.id, NULL, NULL, NEW.reference);

DROP TRIGGER IF EXISTS trg_tp_bu;
CREATE TRIGGER trg_tp_bu BEFORE UPDATE ON teacher_payouts FOR EACH ROW
BEGIN
  IF NEW.teacher_id <> OLD.teacher_id OR NEW.amount <> OLD.amount OR NEW.currency <> OLD.currency
     OR NEW.method <> OLD.method OR NEW.paid_at <> OLD.paid_at OR NEW.recorded_by_id <> OLD.recorded_by_id
     OR OLD.status = 'CANCELLED' OR NOT (NEW.reference <=> OLD.reference) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYOUT_IMMUTABLE: a payout can only be cancelled';
  END IF;
  IF NEW.status = 'CANCELLED' AND OLD.status = 'PAID' THEN
    SET NEW.cancelled_at = UTC_TIMESTAMP(3), NEW.cancelled_by_id = COALESCE(NEW.cancelled_by_id, LEFT(@app_actor_id, 36));
  END IF;
END;

DROP TRIGGER IF EXISTS trg_tp_au;
CREATE TRIGGER trg_tp_au AFTER UPDATE ON teacher_payouts FOR EACH ROW
BEGIN
  IF NEW.status = 'CANCELLED' AND OLD.status = 'PAID' THEN
    CALL sp_post_txn(CONCAT('payout:', NEW.id, ':cancel'), 'TEACHER_PAYOUT_CANCELLED', 'CASH', 'TEACHER_PAYABLE',
                     NEW.teacher_id, NEW.amount, NULL, NULL, NULL, NULL, NEW.id, NULL, NULL, NEW.cancel_reason);
  END IF;
END;

DROP TRIGGER IF EXISTS trg_tp_bd;
CREATE TRIGGER trg_tp_bd BEFORE DELETE ON teacher_payouts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PAYOUT_DELETE_FORBIDDEN: cancel the payout instead';

-- ===== append-only logs ======================================================

DROP TRIGGER IF EXISTS trg_audit_bu;
CREATE TRIGGER trg_audit_bu BEFORE UPDATE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: audit_logs cannot be changed';
DROP TRIGGER IF EXISTS trg_audit_bd;
CREATE TRIGGER trg_audit_bd BEFORE DELETE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: audit_logs cannot be deleted';

DROP TRIGGER IF EXISTS trg_pge_bu;
CREATE TRIGGER trg_pge_bu BEFORE UPDATE ON payment_gateway_events FOR EACH ROW
BEGIN
  -- Raw traffic is frozen; only the processing columns are filled in later.
  IF NEW.event_type <> OLD.event_type OR NOT (NEW.tran_id <=> OLD.tran_id) OR NOT (NEW.val_id <=> OLD.val_id)
     OR NOT (NEW.gateway_status <=> OLD.gateway_status) OR NOT (NEW.amount <=> OLD.amount)
     OR NOT (NEW.signature_valid <=> OLD.signature_valid) OR NEW.dedupe_key <> OLD.dedupe_key
     OR NOT (NEW.payload <=> OLD.payload) OR NOT (NEW.http_status <=> OLD.http_status)
     OR NOT (NEW.ip <=> OLD.ip) OR NEW.received_at <> OLD.received_at THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: raw gateway events cannot be changed';
  END IF;
END;
DROP TRIGGER IF EXISTS trg_pge_bd;
CREATE TRIGGER trg_pge_bd BEFORE DELETE ON payment_gateway_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: gateway events are financial evidence';

-- High-volume logs: never edited; the retention job may purge with
-- SET @app_allow_log_purge = 1 (never unlocks money or audit tables).
DROP TRIGGER IF EXISTS trg_auth_events_bu;
CREATE TRIGGER trg_auth_events_bu BEFORE UPDATE ON auth_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: auth_events cannot be changed';
DROP TRIGGER IF EXISTS trg_auth_events_bd;
CREATE TRIGGER trg_auth_events_bd BEFORE DELETE ON auth_events FOR EACH ROW
BEGIN
  IF NOT (@app_allow_log_purge <=> 1) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: purge only from the retention job';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_mal_bu;
CREATE TRIGGER trg_mal_bu BEFORE UPDATE ON media_access_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: media_access_logs cannot be changed';
DROP TRIGGER IF EXISTS trg_mal_bd;
CREATE TRIGGER trg_mal_bd BEFORE DELETE ON media_access_logs FOR EACH ROW
BEGIN
  IF NOT (@app_allow_log_purge <=> 1) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: purge only from the retention job';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_ae_bu;
CREATE TRIGGER trg_ae_bu BEFORE UPDATE ON analytics_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: analytics_events cannot be changed';
DROP TRIGGER IF EXISTS trg_ae_bd;
CREATE TRIGGER trg_ae_bd BEFORE DELETE ON analytics_events FOR EACH ROW
BEGIN
  IF NOT (@app_allow_log_purge <=> 1) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LOG_APPEND_ONLY: purge only from the retention job';
  END IF;
END;


-- -----------------------------------------------------------------------------
-- 4. Stored procedures for multi-row operations
-- Call them inside the app transaction after setting the session variables.
-- -----------------------------------------------------------------------------

DROP PROCEDURE IF EXISTS sp_publish_lesson;
-- T-06: the draft goes live, the old live revision becomes history, the node
-- title follows the revision and the lesson becomes visible.
CREATE PROCEDURE sp_publish_lesson(IN p_node CHAR(36), IN p_actor CHAR(36))
BEGIN
  DECLARE v_lock CHAR(36) DEFAULT NULL;
  DECLARE v_draft CHAR(36) DEFAULT NULL;
  DECLARE v_title VARCHAR(255) DEFAULT NULL;
  DECLARE v_now DATETIME(3) DEFAULT UTC_TIMESTAMP(3);

  SELECT id INTO v_lock FROM content_nodes WHERE id = p_node AND node_type = 'LESSON' FOR UPDATE;
  IF v_lock IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_NOT_FOUND: no such lesson';
  END IF;
  SELECT id, title INTO v_draft, v_title FROM content_revisions WHERE node_id = p_node AND status = 'DRAFT';
  IF v_draft IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NO_DRAFT_TO_PUBLISH: create a draft first';
  END IF;

  UPDATE content_revisions SET status = 'SUPERSEDED', updated_by_id = p_actor, updated_at = v_now
   WHERE node_id = p_node AND status = 'PUBLISHED';
  UPDATE content_revisions SET status = 'PUBLISHED', published_by_id = p_actor, updated_by_id = p_actor,
                               updated_at = v_now, lock_version = lock_version + 1
   WHERE id = v_draft;
  UPDATE content_nodes SET title = v_title, status = 'PUBLISHED', updated_by_id = p_actor,
                           updated_at = v_now, lock_version = lock_version + 1
   WHERE id = p_node;
END;

DROP PROCEDURE IF EXISTS sp_soft_delete_node;
-- T-07: a node and its whole live subtree share one delete batch.
CREATE PROCEDURE sp_soft_delete_node(IN p_node CHAR(36), IN p_actor CHAR(36))
BEGIN
  DECLARE v_found INT DEFAULT 0;
  DECLARE v_deleted DATETIME(3) DEFAULT NULL;
  DECLARE v_batch CHAR(36) DEFAULT fn_uuid7();
  DECLARE v_now DATETIME(3) DEFAULT UTC_TIMESTAMP(3);

  SELECT COUNT(*), MAX(deleted_at) INTO v_found, v_deleted FROM content_nodes WHERE id = p_node FOR UPDATE;
  IF v_found = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_NOT_FOUND: no such node';
  END IF;
  IF v_deleted IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_ALREADY_DELETED: node is already deleted';
  END IF;

  -- Depth is at most 3, so three self-joins reach every descendant.
  UPDATE content_nodes n
    LEFT JOIN content_nodes p1 ON p1.id = n.parent_id
    LEFT JOIN content_nodes p2 ON p2.id = p1.parent_id
     SET n.deleted_at = v_now, n.deleted_by_id = p_actor, n.delete_batch_id = v_batch,
         n.updated_by_id = p_actor, n.updated_at = v_now
   WHERE n.deleted_at IS NULL
     AND (n.id = p_node OR n.parent_id = p_node OR p1.parent_id = p_node OR p2.parent_id = p_node);
END;

DROP PROCEDURE IF EXISTS sp_restore_node;
-- T-07 / A-03: restores exactly the batch the node was deleted in.
CREATE PROCEDURE sp_restore_node(IN p_node CHAR(36), IN p_actor CHAR(36))
BEGIN
  DECLARE v_batch CHAR(36) DEFAULT NULL;
  DECLARE v_parent CHAR(36) DEFAULT NULL;
  DECLARE v_scope CHAR(36) DEFAULT NULL;
  DECLARE v_key VARCHAR(64) DEFAULT NULL;
  DECLARE v_now DATETIME(3) DEFAULT UTC_TIMESTAMP(3);

  SELECT delete_batch_id, parent_id, sibling_scope, sort_key INTO v_batch, v_parent, v_scope, v_key
    FROM content_nodes WHERE id = p_node FOR UPDATE;
  IF v_batch IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NODE_NOT_DELETED: node is not deleted';
  END IF;
  IF v_parent IS NOT NULL AND EXISTS (SELECT 1 FROM content_nodes WHERE id = v_parent AND delete_batch_id = v_batch) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NOT_BATCH_ROOT: restore the parent that was deleted with this node';
  END IF;
  IF EXISTS (SELECT 1 FROM content_nodes WHERE sibling_scope = v_scope AND sort_key = v_key
                AND deleted_at IS NULL AND id <> p_node) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SORT_KEY_CONFLICT: give the node a new sort_key before restoring';
  END IF;

  SET @app_restore_batch = v_batch;
  UPDATE content_nodes SET deleted_at = NULL, updated_by_id = p_actor, updated_at = v_now
   WHERE delete_batch_id = v_batch
   ORDER BY depth;
  SET @app_restore_batch = NULL;
END;


-- -----------------------------------------------------------------------------
-- 5. Read helpers
-- -----------------------------------------------------------------------------

-- One row per node with is_visible = node and every ancestor published and
-- not deleted. Course status is checked by the callers (enrolled students keep
-- access to an unpublished course; visitors don't).
CREATE OR REPLACE VIEW v_node_visibility AS
SELECT n.id, n.course_id, n.node_type, n.parent_id, n.is_free_preview,
       (n.status = 'PUBLISHED' AND n.deleted_at IS NULL
        AND (p1.id IS NULL OR (p1.status = 'PUBLISHED' AND p1.deleted_at IS NULL))
        AND (p2.id IS NULL OR (p2.status = 'PUBLISHED' AND p2.deleted_at IS NULL))
        AND (p3.id IS NULL OR (p3.status = 'PUBLISHED' AND p3.deleted_at IS NULL))) AS is_visible
  FROM content_nodes n
  LEFT JOIN content_nodes p1 ON p1.id = n.parent_id
  LEFT JOIN content_nodes p2 ON p2.id = p1.parent_id
  LEFT JOIN content_nodes p3 ON p3.id = p2.parent_id;

DROP FUNCTION IF EXISTS fn_can_access_node;
-- X-03 / X-04: run before issuing any signed URL. Returns 'OK' or a deny reason.
-- p_user may be NULL (visitor).
CREATE FUNCTION fn_can_access_node(p_user CHAR(36), p_node CHAR(36))
RETURNS VARCHAR(32) NOT DETERMINISTIC READS SQL DATA
BEGIN
  DECLARE v_course CHAR(36) DEFAULT NULL;
  DECLARE v_visible TINYINT DEFAULT 0;
  DECLARE v_preview TINYINT DEFAULT 0;
  DECLARE v_cstatus VARCHAR(16) DEFAULT NULL;
  DECLARE v_cdeleted DATETIME(3) DEFAULT NULL;

  SELECT v.course_id, v.is_visible, v.is_free_preview, c.status, c.deleted_at
    INTO v_course, v_visible, v_preview, v_cstatus, v_cdeleted
    FROM v_node_visibility v JOIN courses c ON c.id = v.course_id
   WHERE v.id = p_node;
  IF v_course IS NULL THEN RETURN 'NODE_NOT_FOUND'; END IF;

  IF p_user IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND status = 'ACTIVE') THEN
      RETURN 'USER_NOT_ACTIVE';
    END IF;
    -- Teachers of the course and platform admins see drafts too.
    IF fn_is_platform_admin(p_user) = 1
       OR EXISTS (SELECT 1 FROM course_teachers WHERE course_id = v_course AND user_id = p_user AND status = 'ACTIVE') THEN
      RETURN 'OK';
    END IF;
  END IF;

  IF v_visible = 0 OR v_cdeleted IS NOT NULL THEN RETURN 'NODE_NOT_VISIBLE'; END IF;
  IF v_preview = 1 AND v_cstatus = 'PUBLISHED' THEN RETURN 'OK'; END IF;
  IF p_user IS NULL THEN RETURN 'LOGIN_REQUIRED'; END IF;
  IF EXISTS (SELECT 1 FROM enrollments WHERE user_id = p_user AND course_id = v_course AND status = 'ACTIVE') THEN
    RETURN 'OK';
  END IF;
  RETURN 'NOT_ENROLLED';
END;

DROP FUNCTION IF EXISTS fn_course_progress;
-- S-06: % of currently visible lessons completed. Lessons added or removed
-- after a student finished change the percentage, as they should.
CREATE FUNCTION fn_course_progress(p_user CHAR(36), p_course CHAR(36))
RETURNS DECIMAL(5,2) NOT DETERMINISTIC READS SQL DATA
BEGIN
  DECLARE v_total INT DEFAULT 0;
  DECLARE v_done INT DEFAULT 0;
  SELECT COUNT(*), COALESCE(SUM(lp.status = 'COMPLETED'), 0) INTO v_total, v_done
    FROM v_node_visibility v
    LEFT JOIN lesson_progress lp ON lp.node_id = v.id AND lp.user_id = p_user
   WHERE v.course_id = p_course AND v.node_type = 'LESSON' AND v.is_visible = 1;
  IF v_total = 0 THEN RETURN 0; END IF;
  RETURN ROUND(100 * v_done / v_total, 2);
END;


-- -----------------------------------------------------------------------------
-- 6. Views for admin screens and jobs
-- -----------------------------------------------------------------------------

-- V-01 catalog.
CREATE OR REPLACE VIEW v_course_catalog AS
SELECT c.id, c.slug, c.title, c.subtitle, c.language, c.price, c.currency, c.thumbnail_media_id,
       c.published_at, u.full_name AS course_admin_name
  FROM courses c JOIN users u ON u.id = c.course_admin_id
 WHERE c.status = 'PUBLISHED' AND c.deleted_at IS NULL;

-- V-03 outline for visitors: titles only, visible nodes only.
CREATE OR REPLACE VIEW v_public_outline AS
SELECT n.id, n.course_id, n.parent_id, n.node_type, n.depth, n.sort_key, n.title, n.is_free_preview
  FROM content_nodes n
  JOIN v_node_visibility v ON v.id = n.id AND v.is_visible = 1
  JOIN courses c ON c.id = n.course_id AND c.status = 'PUBLISHED' AND c.deleted_at IS NULL;

-- A-08 / payouts: what each teacher is owed.
CREATE OR REPLACE VIEW v_teacher_balances AS
SELECT u.id AS teacher_id, u.full_name,
       COALESCE(e.earned, 0) AS earned,
       COALESCE(p.paid_out, 0) AS paid_out,
       COALESCE(e.earned, 0) - COALESCE(p.paid_out, 0) AS balance
  FROM users u
  LEFT JOIN (SELECT teacher_id, SUM(amount) AS earned FROM teacher_earnings GROUP BY teacher_id) e ON e.teacher_id = u.id
  LEFT JOIN (SELECT teacher_id, SUM(amount) AS paid_out FROM teacher_payouts WHERE status = 'PAID' GROUP BY teacher_id) p ON p.teacher_id = u.id
 WHERE e.teacher_id IS NOT NULL OR p.teacher_id IS NOT NULL;

-- Ledger balances: debits − credits per account (per teacher for payables).
-- The grand total across all accounts is always 0.
CREATE OR REPLACE VIEW v_ledger_balances AS
SELECT account, teacher_id, SUM(debit) AS debits, SUM(credit) AS credits, SUM(debit) - SUM(credit) AS balance
  FROM (SELECT debit_account AS account, IF(debit_account = 'TEACHER_PAYABLE', teacher_id, NULL) AS teacher_id,
               amount AS debit, 0 AS credit FROM transaction_logs
        UNION ALL
        SELECT credit_account, IF(credit_account = 'TEACHER_PAYABLE', teacher_id, NULL), 0, amount FROM transaction_logs) x
 GROUP BY account, teacher_id;

-- Reconciliation: the ledger must agree with the operational tables.
CREATE OR REPLACE VIEW v_ledger_reconciliation AS
SELECT 'captured_vs_ledger' AS check_name,
       (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE status = 'VALIDATED') AS operational,
       (SELECT COALESCE(SUM(amount), 0) FROM transaction_logs WHERE txn_type = 'PAYMENT_CAPTURED') AS ledger
UNION ALL
SELECT 'refunds_vs_ledger',
       (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r WHERE r.status = 'COMPLETED'),
       (SELECT COALESCE(SUM(amount), 0) FROM transaction_logs WHERE txn_type IN ('REFUND_ISSUED', 'UNAPPLIED_PAYMENT_REFUNDED'))
UNION ALL
SELECT 'teacher_balance_vs_ledger',
       (SELECT COALESCE(SUM(balance), 0) FROM v_teacher_balances),
       (SELECT -COALESCE(SUM(balance), 0) FROM v_ledger_balances WHERE account = 'TEACHER_PAYABLE');

-- A-05: payments a human must look at.
CREATE OR REPLACE VIEW v_payments_needing_review AS
SELECT p.*, o.order_no, o.user_id, o.course_id,
       (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r WHERE r.payment_id = p.id AND r.status = 'COMPLETED') AS refunded
  FROM payments p JOIN orders o ON o.id = p.order_id
 WHERE p.status = 'ON_HOLD'
    OR (p.status IN ('DUPLICATE', 'REJECTED') AND p.amount > (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r
                                                WHERE r.payment_id = p.id AND r.status = 'COMPLETED'))
    OR p.requires_review = 1;

-- Reconciliation job: attempts with no final answer after 15 minutes →
-- ask SSLCommerz' transaction query API.
CREATE OR REPLACE VIEW v_stale_pending_payments AS
SELECT p.id, p.order_id, p.tran_id, p.status, p.initiated_at, p.last_checked_at
  FROM payments p
 WHERE p.status IN ('INITIATED', 'PENDING') AND p.initiated_at < UTC_TIMESTAMP(3) - INTERVAL 15 MINUTE;

-- Order-expiry job.
CREATE OR REPLACE VIEW v_orders_to_expire AS
SELECT id, order_no, user_id, course_id, expires_at FROM orders
 WHERE status = 'PENDING' AND expires_at <= UTC_TIMESTAMP(3);

-- Drift check for the trigger-maintained coupon counter (should be empty).
CREATE OR REPLACE VIEW v_coupon_counter_drift AS
SELECT x.id, x.code, x.active_redemptions, x.actual
  FROM (SELECT c.id, c.code, c.active_redemptions,
               (SELECT COUNT(*) FROM coupon_redemptions r
                 WHERE r.coupon_id = c.id AND r.status IN ('RESERVED', 'REDEEMED')) AS actual
          FROM coupons c) x
 WHERE x.active_redemptions <> x.actual;

-- X-03 piracy signal: one account streaming from many IPs in a week.
CREATE OR REPLACE VIEW v_possible_account_sharing AS
SELECT user_id, COUNT(DISTINCT ip) AS distinct_ips, COUNT(*) AS url_requests, MAX(created_at) AS last_seen
  FROM media_access_logs
 WHERE granted = 1 AND user_id IS NOT NULL AND created_at > UTC_TIMESTAMP(3) - INTERVAL 7 DAY
 GROUP BY user_id
HAVING COUNT(DISTINCT ip) > 5;


-- -----------------------------------------------------------------------------
-- 7. Seed
-- -----------------------------------------------------------------------------
INSERT INTO platform_settings (setting_key, `value`, description, updated_at) VALUES
  ('order_ttl_minutes',    CAST('60' AS JSON),     'Minutes before a pending order expires (decimals allowed)',                 UTC_TIMESTAMP(3)),
  ('refund_window_days',   CAST('7' AS JSON),      'Refund window after payment (decision #4)',               UTC_TIMESTAMP(3)),
  ('gateway_min_amount',   CAST('10' AS JSON),     'Smallest amount SSLCommerz accepts (BDT)',                UTC_TIMESTAMP(3)),
  ('gateway_max_amount',   CAST('500000' AS JSON), 'Largest amount SSLCommerz accepts (BDT)',                 UTC_TIMESTAMP(3)),
  ('max_payment_attempts', CAST('10' AS JSON),     'Payment attempts allowed per order',                      UTC_TIMESTAMP(3)),
  ('max_login_failures',   CAST('5' AS JSON),      'Failed logins before a temporary lockout (app reads it)', UTC_TIMESTAMP(3)),
  ('lockout_minutes',      CAST('15' AS JSON),     'Lockout length (app reads it)',                           UTC_TIMESTAMP(3))
ON DUPLICATE KEY UPDATE setting_key = setting_key;
