-- CreateTable
CREATE TABLE `users` (
    `id` CHAR(36) NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `email_normalized` VARCHAR(254) NOT NULL DEFAULT '',
    `email_verified_at` DATETIME(3) NULL,
    `password_hash` VARCHAR(255) NULL,
    `password_changed_at` DATETIME(3) NULL,
    `must_change_password` BOOLEAN NOT NULL DEFAULT false,
    `temp_password_expires_at` DATETIME(3) NULL,
    `full_name` VARCHAR(150) NOT NULL,
    `phone` VARCHAR(20) NULL,
    `phone_verified_at` DATETIME(3) NULL,
    `verified_phone` VARCHAR(20) NULL,
    `role` ENUM('STUDENT', 'TEACHER', 'PLATFORM_ADMIN') NOT NULL DEFAULT 'STUDENT',
    `status` ENUM('ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'ACTIVE',
    `status_reason` VARCHAR(500) NULL,
    `preferred_locale` ENUM('en', 'bn') NOT NULL DEFAULT 'bn',
    `bio` TEXT NULL,
    `avatar_media_id` CHAR(36) NULL,
    `failed_login_count` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `locked_until` DATETIME(3) NULL,
    `last_login_at` DATETIME(3) NULL,
    `first_touch_id` BIGINT UNSIGNED NULL,
    `signup_touch_id` BIGINT UNSIGNED NULL,
    `created_by_id` CHAR(36) NULL,
    `lock_version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `users_email_normalized_key`(`email_normalized`),
    UNIQUE INDEX `users_verified_phone_key`(`verified_phone`),
    INDEX `users_role_status_idx`(`role`, `status`),
    INDEX `users_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_sessions` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `family_id` CHAR(36) NOT NULL,
    `token_hash` CHAR(64) NOT NULL,
    `rotated_from_id` CHAR(36) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(500) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `last_used_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `revoke_reason` ENUM('LOGOUT', 'ROTATED', 'REUSE_DETECTED', 'PASSWORD_CHANGED', 'USER_SUSPENDED', 'ADMIN_REVOKED') NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `auth_sessions_token_hash_key`(`token_hash`),
    INDEX `auth_sessions_user_id_revoked_at_idx`(`user_id`, `revoked_at`),
    INDEX `auth_sessions_family_id_idx`(`family_id`),
    INDEX `auth_sessions_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `verification_tokens` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `purpose` ENUM('EMAIL_VERIFY', 'PASSWORD_RESET', 'EMAIL_CHANGE', 'PHONE_VERIFY') NOT NULL,
    `channel` ENUM('EMAIL', 'SMS') NOT NULL DEFAULT 'EMAIL',
    `target` VARCHAR(254) NOT NULL,
    `token_hash` CHAR(64) NOT NULL,
    `attempts` TINYINT UNSIGNED NOT NULL DEFAULT 0,
    `max_attempts` TINYINT UNSIGNED NOT NULL DEFAULT 5,
    `expires_at` DATETIME(3) NOT NULL,
    `consumed_at` DATETIME(3) NULL,
    `invalidated_at` DATETIME(3) NULL,
    `live_guard` BOOLEAN NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `verification_tokens_token_hash_key`(`token_hash`),
    INDEX `verification_tokens_expires_at_idx`(`expires_at`),
    UNIQUE INDEX `verification_tokens_user_id_purpose_live_guard_key`(`user_id`, `purpose`, `live_guard`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `attribution_touches` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `anonymous_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NULL,
    `channel` ENUM('DIRECT', 'ORGANIC_SEARCH', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'LINKEDIN', 'GOOGLE_ADS', 'EMAIL', 'REFERRAL', 'OTHER') NOT NULL DEFAULT 'DIRECT',
    `utm_source` VARCHAR(100) NULL,
    `utm_medium` VARCHAR(100) NULL,
    `utm_campaign` VARCHAR(150) NULL,
    `utm_content` VARCHAR(150) NULL,
    `utm_term` VARCHAR(150) NULL,
    `fbclid` VARCHAR(255) NULL,
    `gclid` VARCHAR(255) NULL,
    `ttclid` VARCHAR(255) NULL,
    `referrer` VARCHAR(1000) NULL,
    `landing_path` VARCHAR(1000) NOT NULL,
    `ip_hash` CHAR(64) NULL,
    `user_agent` VARCHAR(500) NULL,
    `occurred_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `attribution_touches_anonymous_id_occurred_at_idx`(`anonymous_id`, `occurred_at`),
    INDEX `attribution_touches_user_id_idx`(`user_id`),
    INDEX `attribution_touches_channel_utm_campaign_occurred_at_idx`(`channel`, `utm_campaign`, `occurred_at`),
    INDEX `attribution_touches_occurred_at_idx`(`occurred_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_settings` (
    `setting_key` VARCHAR(64) NOT NULL,
    `value` JSON NOT NULL,
    `description` VARCHAR(500) NULL,
    `updated_by_id` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`setting_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `courses` (
    `id` CHAR(36) NOT NULL,
    `slug` VARCHAR(160) NOT NULL,
    `title` VARCHAR(255) NOT NULL,
    `subtitle` VARCHAR(500) NULL,
    `overview` JSON NULL,
    `language` ENUM('en', 'bn') NOT NULL,
    `thumbnail_media_id` CHAR(36) NULL,
    `price` DECIMAL(12, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
    `status` ENUM('DRAFT', 'PUBLISHED', 'UNPUBLISHED') NOT NULL DEFAULT 'DRAFT',
    `course_admin_id` CHAR(36) NOT NULL,
    `published_at` DATETIME(3) NULL,
    `first_published_at` DATETIME(3) NULL,
    `created_by_id` CHAR(36) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by_id` CHAR(36) NULL,
    `delete_reason` VARCHAR(500) NULL,
    `lock_version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `courses_slug_key`(`slug`),
    INDEX `courses_status_deleted_at_idx`(`status`, `deleted_at`),
    INDEX `courses_course_admin_id_idx`(`course_admin_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `course_slug_redirects` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `old_slug` VARCHAR(160) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `course_slug_redirects_old_slug_key`(`old_slug`),
    INDEX `course_slug_redirects_course_id_idx`(`course_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `course_teachers` (
    `id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `status` ENUM('ACTIVE', 'REMOVED') NOT NULL DEFAULT 'ACTIVE',
    `show_on_course_page` BOOLEAN NOT NULL DEFAULT true,
    `display_order` SMALLINT NOT NULL DEFAULT 0,
    `added_by_id` CHAR(36) NOT NULL,
    `added_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `removed_by_id` CHAR(36) NULL,
    `removed_at` DATETIME(3) NULL,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `course_teachers_user_id_status_idx`(`user_id`, `status`),
    UNIQUE INDEX `course_teachers_course_id_user_id_key`(`course_id`, `user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `content_nodes` (
    `id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `parent_id` CHAR(36) NULL,
    `node_type` ENUM('CHAPTER', 'SECTION', 'SUBSECTION', 'LESSON', 'QUIZ') NOT NULL,
    `depth` TINYINT UNSIGNED NOT NULL DEFAULT 0,
    `sibling_scope` CHAR(36) NOT NULL DEFAULT '',
    `sort_key` VARCHAR(64) NOT NULL,
    `title` VARCHAR(255) NOT NULL,
    `status` ENUM('DRAFT', 'PUBLISHED', 'UNPUBLISHED') NOT NULL DEFAULT 'DRAFT',
    `is_free_preview` BOOLEAN NOT NULL DEFAULT false,
    `published_at` DATETIME(3) NULL,
    `first_published_at` DATETIME(3) NULL,
    `created_by_id` CHAR(36) NOT NULL,
    `updated_by_id` CHAR(36) NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by_id` CHAR(36) NULL,
    `delete_batch_id` CHAR(36) NULL,
    `alive_guard` BOOLEAN NULL,
    `lock_version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `content_nodes_course_id_node_type_status_deleted_at_idx`(`course_id`, `node_type`, `status`, `deleted_at`),
    INDEX `content_nodes_parent_id_idx`(`parent_id`),
    INDEX `content_nodes_delete_batch_id_idx`(`delete_batch_id`),
    UNIQUE INDEX `content_nodes_id_course_id_key`(`id`, `course_id`),
    UNIQUE INDEX `content_nodes_sibling_scope_sort_key_alive_guard_key`(`sibling_scope`, `sort_key`, `alive_guard`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `content_revisions` (
    `id` CHAR(36) NOT NULL,
    `node_id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `revision_no` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `status` ENUM('DRAFT', 'PUBLISHED', 'SUPERSEDED') NOT NULL DEFAULT 'DRAFT',
    `content_kind` ENUM('TEXT', 'PDF', 'VIDEO', 'IMAGE', 'FILE') NOT NULL,
    `title` VARCHAR(255) NOT NULL,
    `body` JSON NULL,
    `media_asset_id` CHAR(36) NULL,
    `estimated_minutes` SMALLINT UNSIGNED NULL,
    `created_by_id` CHAR(36) NOT NULL,
    `updated_by_id` CHAR(36) NULL,
    `published_at` DATETIME(3) NULL,
    `published_by_id` CHAR(36) NULL,
    `superseded_at` DATETIME(3) NULL,
    `draft_guard` BOOLEAN NULL,
    `published_guard` BOOLEAN NULL,
    `lock_version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `content_revisions_course_id_status_idx`(`course_id`, `status`),
    INDEX `content_revisions_media_asset_id_idx`(`media_asset_id`),
    UNIQUE INDEX `content_revisions_node_id_revision_no_key`(`node_id`, `revision_no`),
    UNIQUE INDEX `content_revisions_node_id_draft_guard_key`(`node_id`, `draft_guard`),
    UNIQUE INDEX `content_revisions_node_id_published_guard_key`(`node_id`, `published_guard`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `content_revision_attachments` (
    `id` CHAR(36) NOT NULL,
    `revision_id` CHAR(36) NOT NULL,
    `media_asset_id` CHAR(36) NOT NULL,
    `label` VARCHAR(255) NULL,
    `sort_order` SMALLINT NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `content_revision_attachments_media_asset_id_idx`(`media_asset_id`),
    UNIQUE INDEX `content_revision_attachments_revision_id_media_asset_id_key`(`revision_id`, `media_asset_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `media_assets` (
    `id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NULL,
    `kind` ENUM('VIDEO', 'PDF', 'IMAGE', 'FILE') NOT NULL,
    `provider` ENUM('S3', 'CLOUDFLARE_STREAM', 'BUNNY_STREAM') NOT NULL,
    `storage_key` VARCHAR(512) NOT NULL,
    `bucket` VARCHAR(100) NULL,
    `original_filename` VARCHAR(255) NOT NULL,
    `mime_type` VARCHAR(127) NOT NULL,
    `size_bytes` BIGINT UNSIGNED NULL,
    `checksum_sha256` CHAR(64) NULL,
    `duration_seconds` INTEGER UNSIGNED NULL,
    `page_count` SMALLINT UNSIGNED NULL,
    `width` SMALLINT UNSIGNED NULL,
    `height` SMALLINT UNSIGNED NULL,
    `status` ENUM('PENDING_UPLOAD', 'PROCESSING', 'READY', 'FAILED', 'DELETED') NOT NULL DEFAULT 'PENDING_UPLOAD',
    `visibility` ENUM('PRIVATE', 'PUBLIC') NOT NULL DEFAULT 'PRIVATE',
    `error_message` VARCHAR(1000) NULL,
    `created_by_id` CHAR(36) NOT NULL,
    `ready_at` DATETIME(3) NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `media_assets_course_id_kind_status_idx`(`course_id`, `kind`, `status`),
    INDEX `media_assets_status_created_at_idx`(`status`, `created_at`),
    UNIQUE INDEX `media_assets_provider_storage_key_key`(`provider`, `storage_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quizzes` (
    `id` CHAR(36) NOT NULL,
    `node_id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `pass_percent` DECIMAL(5, 2) NOT NULL DEFAULT 60.00,
    `shuffle_questions` BOOLEAN NOT NULL DEFAULT false,
    `shuffle_options` BOOLEAN NOT NULL DEFAULT true,
    `show_correct_answers` BOOLEAN NOT NULL DEFAULT true,
    `time_limit_seconds` INTEGER UNSIGNED NULL,
    `max_attempts` SMALLINT UNSIGNED NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `lock_version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `quizzes_node_id_key`(`node_id`),
    INDEX `quizzes_course_id_idx`(`course_id`),
    UNIQUE INDEX `quizzes_node_id_course_id_key`(`node_id`, `course_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quiz_questions` (
    `id` CHAR(36) NOT NULL,
    `quiz_id` CHAR(36) NOT NULL,
    `question_type` ENUM('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE') NOT NULL,
    `prompt` JSON NOT NULL,
    `explanation` JSON NULL,
    `media_asset_id` CHAR(36) NULL,
    `points` DECIMAL(6, 2) NOT NULL DEFAULT 1.00,
    `sort_key` VARCHAR(64) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `quiz_questions_quiz_id_deleted_at_sort_key_idx`(`quiz_id`, `deleted_at`, `sort_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quiz_options` (
    `id` CHAR(36) NOT NULL,
    `question_id` CHAR(36) NOT NULL,
    `label` VARCHAR(1000) NOT NULL,
    `is_correct` BOOLEAN NOT NULL DEFAULT false,
    `sort_key` VARCHAR(64) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `quiz_options_question_id_deleted_at_idx`(`question_id`, `deleted_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quiz_attempts` (
    `id` CHAR(36) NOT NULL,
    `quiz_id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `attempt_no` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `quiz_version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `status` ENUM('IN_PROGRESS', 'SUBMITTED', 'ABANDONED') NOT NULL DEFAULT 'IN_PROGRESS',
    `questions_snapshot` JSON NOT NULL,
    `score_points` DECIMAL(8, 2) NULL,
    `max_points` DECIMAL(8, 2) NULL,
    `score_percent` DECIMAL(5, 2) NULL,
    `passed` BOOLEAN NULL,
    `is_teacher_preview` BOOLEAN NOT NULL DEFAULT false,
    `started_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `submitted_at` DATETIME(3) NULL,
    `in_progress_guard` BOOLEAN NULL,

    INDEX `quiz_attempts_user_id_course_id_idx`(`user_id`, `course_id`),
    INDEX `quiz_attempts_course_id_submitted_at_idx`(`course_id`, `submitted_at`),
    UNIQUE INDEX `quiz_attempts_quiz_id_user_id_attempt_no_key`(`quiz_id`, `user_id`, `attempt_no`),
    UNIQUE INDEX `quiz_attempts_quiz_id_user_id_in_progress_guard_key`(`quiz_id`, `user_id`, `in_progress_guard`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quiz_attempt_answers` (
    `id` CHAR(36) NOT NULL,
    `attempt_id` CHAR(36) NOT NULL,
    `question_id` CHAR(36) NOT NULL,
    `selected_option_ids` JSON NOT NULL,
    `is_correct` BOOLEAN NULL,
    `points_awarded` DECIMAL(6, 2) NULL,
    `answered_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `quiz_attempt_answers_question_id_is_correct_idx`(`question_id`, `is_correct`),
    UNIQUE INDEX `quiz_attempt_answers_attempt_id_question_id_key`(`attempt_id`, `question_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `enrollments` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `status` ENUM('ACTIVE', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
    `source` ENUM('PURCHASE', 'MANUAL_GRANT', 'FREE') NOT NULL,
    `order_id` CHAR(36) NULL,
    `granted_by_id` CHAR(36) NULL,
    `grant_reason` VARCHAR(500) NULL,
    `granted_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `revoked_by_id` CHAR(36) NULL,
    `revoke_reason` VARCHAR(500) NULL,
    `last_node_id` CHAR(36) NULL,
    `last_accessed_at` DATETIME(3) NULL,
    `completed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `enrollments_course_id_status_idx`(`course_id`, `status`),
    INDEX `enrollments_order_id_idx`(`order_id`),
    UNIQUE INDEX `enrollments_user_id_course_id_key`(`user_id`, `course_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `lesson_progress` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `node_id` CHAR(36) NOT NULL,
    `status` ENUM('IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'IN_PROGRESS',
    `position_seconds` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `position_page` SMALLINT UNSIGNED NULL,
    `time_spent_seconds` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `first_viewed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_viewed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completed_at` DATETIME(3) NULL,

    INDEX `lesson_progress_course_id_node_id_status_idx`(`course_id`, `node_id`, `status`),
    INDEX `lesson_progress_user_id_course_id_last_viewed_at_idx`(`user_id`, `course_id`, `last_viewed_at`),
    UNIQUE INDEX `lesson_progress_user_id_node_id_key`(`user_id`, `node_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `coupons` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `code_normalized` VARCHAR(40) NOT NULL DEFAULT '',
    `course_id` CHAR(36) NULL,
    `discount_type` ENUM('PERCENT', 'FIXED') NOT NULL,
    `discount_value` DECIMAL(12, 2) NOT NULL,
    `max_discount_amount` DECIMAL(12, 2) NULL,
    `min_order_amount` DECIMAL(12, 2) NULL,
    `max_redemptions` INTEGER UNSIGNED NULL,
    `per_user_limit` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    `active_redemptions` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `starts_at` DATETIME(3) NULL,
    `ends_at` DATETIME(3) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `description` VARCHAR(500) NULL,
    `created_by_id` CHAR(36) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `deleted_by_id` CHAR(36) NULL,
    `alive_guard` BOOLEAN NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `coupons_course_id_idx`(`course_id`),
    UNIQUE INDEX `coupons_code_normalized_alive_guard_key`(`code_normalized`, `alive_guard`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `coupon_redemptions` (
    `id` CHAR(36) NOT NULL,
    `coupon_id` CHAR(36) NOT NULL,
    `order_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `status` ENUM('RESERVED', 'REDEEMED', 'RELEASED') NOT NULL DEFAULT 'RESERVED',
    `discount_amount` DECIMAL(12, 2) NOT NULL,
    `reserved_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `redeemed_at` DATETIME(3) NULL,
    `released_at` DATETIME(3) NULL,

    UNIQUE INDEX `coupon_redemptions_order_id_key`(`order_id`),
    INDEX `coupon_redemptions_coupon_id_user_id_status_idx`(`coupon_id`, `user_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `order_number_counters` (
    `year` SMALLINT UNSIGNED NOT NULL,
    `last_value` INTEGER UNSIGNED NOT NULL DEFAULT 0,

    PRIMARY KEY (`year`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `orders` (
    `id` CHAR(36) NOT NULL,
    `order_no` VARCHAR(20) NOT NULL DEFAULT '',
    `user_id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `status` ENUM('PENDING', 'PAID', 'CANCELLED', 'EXPIRED', 'PARTIALLY_REFUNDED', 'REFUNDED') NOT NULL DEFAULT 'PENDING',
    `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
    `course_title` VARCHAR(255) NOT NULL DEFAULT '',
    `list_price` DECIMAL(12, 2) NOT NULL,
    `discount_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `total_amount` DECIMAL(12, 2) NOT NULL,
    `refunded_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `coupon_id` CHAR(36) NULL,
    `coupon_code` VARCHAR(40) NULL,
    `attribution_touch_id` BIGINT UNSIGNED NULL,
    `expires_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `paid_at` DATETIME(3) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `expired_at` DATETIME(3) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(500) NULL,
    `pending_guard` BOOLEAN NULL,
    `lock_version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `orders_order_no_key`(`order_no`),
    INDEX `orders_user_id_created_at_idx`(`user_id`, `created_at`),
    INDEX `orders_course_id_status_paid_at_idx`(`course_id`, `status`, `paid_at`),
    INDEX `orders_status_expires_at_idx`(`status`, `expires_at`),
    INDEX `orders_paid_at_idx`(`paid_at`),
    UNIQUE INDEX `orders_user_id_course_id_pending_guard_key`(`user_id`, `course_id`, `pending_guard`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payments` (
    `id` CHAR(36) NOT NULL,
    `order_id` CHAR(36) NOT NULL,
    `tran_id` VARCHAR(64) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
    `status` ENUM('INITIATED', 'PENDING', 'VALIDATED', 'FAILED', 'CANCELLED', 'EXPIRED', 'ON_HOLD', 'DUPLICATE', 'REJECTED') NOT NULL DEFAULT 'INITIATED',
    `gateway_session_key` VARCHAR(255) NULL,
    `val_id` VARCHAR(100) NULL,
    `bank_tran_id` VARCHAR(100) NULL,
    `validated_amount` DECIMAL(12, 2) NULL,
    `validated_currency` CHAR(3) NULL,
    `store_amount` DECIMAL(12, 2) NULL,
    `card_type` VARCHAR(50) NULL,
    `card_brand` VARCHAR(50) NULL,
    `card_issuer` VARCHAR(100) NULL,
    `risk_level` TINYINT NULL,
    `risk_title` VARCHAR(100) NULL,
    `failure_reason` VARCHAR(500) NULL,
    `requires_review` BOOLEAN NOT NULL DEFAULT false,
    `review_note` VARCHAR(1000) NULL,
    `reviewed_by_id` CHAR(36) NULL,
    `reviewed_at` DATETIME(3) NULL,
    `initiated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `validated_at` DATETIME(3) NULL,
    `failed_at` DATETIME(3) NULL,
    `last_checked_at` DATETIME(3) NULL,
    `validated_guard` BOOLEAN NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `payments_tran_id_key`(`tran_id`),
    UNIQUE INDEX `payments_val_id_key`(`val_id`),
    INDEX `payments_order_id_status_idx`(`order_id`, `status`),
    INDEX `payments_status_initiated_at_idx`(`status`, `initiated_at`),
    UNIQUE INDEX `payments_order_id_validated_guard_key`(`order_id`, `validated_guard`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `refunds` (
    `id` CHAR(36) NOT NULL,
    `order_id` CHAR(36) NOT NULL,
    `payment_id` CHAR(36) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
    `method` ENUM('GATEWAY', 'MANUAL') NOT NULL DEFAULT 'GATEWAY',
    `status` ENUM('REQUESTED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED') NOT NULL DEFAULT 'REQUESTED',
    `reason` VARCHAR(1000) NOT NULL,
    `revoke_access` BOOLEAN NOT NULL DEFAULT true,
    `override_window` BOOLEAN NOT NULL DEFAULT false,
    `override_reason` VARCHAR(500) NULL,
    `gateway_refund_ref` VARCHAR(100) NULL,
    `external_reference` VARCHAR(150) NULL,
    `failure_reason` VARCHAR(500) NULL,
    `requested_by_id` CHAR(36) NOT NULL,
    `processed_by_id` CHAR(36) NULL,
    `requested_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completed_at` DATETIME(3) NULL,
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `refunds_gateway_refund_ref_key`(`gateway_refund_ref`),
    INDEX `refunds_order_id_status_idx`(`order_id`, `status`),
    INDEX `refunds_payment_id_idx`(`payment_id`),
    INDEX `refunds_status_requested_at_idx`(`status`, `requested_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `course_revenue_shares` (
    `id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `teacher_id` CHAR(36) NOT NULL,
    `share_percent` DECIMAL(5, 2) NOT NULL,
    `effective_from` DATETIME(3) NOT NULL,
    `effective_to` DATETIME(3) NULL,
    `note` VARCHAR(500) NULL,
    `set_by_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `course_revenue_shares_course_id_effective_from_idx`(`course_id`, `effective_from`),
    INDEX `course_revenue_shares_teacher_id_course_id_effective_from_idx`(`teacher_id`, `course_id`, `effective_from`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `teacher_earnings` (
    `id` CHAR(36) NOT NULL,
    `teacher_id` CHAR(36) NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `order_id` CHAR(36) NULL,
    `refund_id` CHAR(36) NULL,
    `entry_type` ENUM('SALE', 'REVERSAL', 'ADJUSTMENT') NOT NULL,
    `base_amount` DECIMAL(12, 2) NOT NULL,
    `share_percent` DECIMAL(5, 2) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `note` VARCHAR(500) NULL,
    `created_by_id` CHAR(36) NULL,
    `sale_guard` BOOLEAN NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `teacher_earnings_teacher_id_created_at_idx`(`teacher_id`, `created_at`),
    INDEX `teacher_earnings_course_id_created_at_idx`(`course_id`, `created_at`),
    UNIQUE INDEX `teacher_earnings_order_id_teacher_id_sale_guard_key`(`order_id`, `teacher_id`, `sale_guard`),
    UNIQUE INDEX `teacher_earnings_refund_id_teacher_id_key`(`refund_id`, `teacher_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `teacher_payouts` (
    `id` CHAR(36) NOT NULL,
    `teacher_id` CHAR(36) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
    `status` ENUM('PAID', 'CANCELLED') NOT NULL DEFAULT 'PAID',
    `method` ENUM('BANK_TRANSFER', 'BKASH', 'NAGAD', 'ROCKET', 'CASH', 'OTHER') NOT NULL,
    `reference` VARCHAR(150) NULL,
    `period_from` DATETIME(3) NULL,
    `period_to` DATETIME(3) NULL,
    `note` VARCHAR(500) NULL,
    `paid_at` DATETIME(3) NOT NULL,
    `recorded_by_id` CHAR(36) NOT NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancelled_by_id` CHAR(36) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `teacher_payouts_teacher_id_paid_at_idx`(`teacher_id`, `paid_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transaction_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `txn_ref` VARCHAR(120) NOT NULL,
    `txn_type` ENUM('PAYMENT_CAPTURED', 'GATEWAY_FEE', 'UNAPPLIED_PAYMENT_CAPTURED', 'REFUND_ISSUED', 'UNAPPLIED_PAYMENT_REFUNDED', 'TEACHER_EARNING', 'TEACHER_EARNING_REVERSAL', 'TEACHER_ADJUSTMENT', 'TEACHER_PAYOUT', 'TEACHER_PAYOUT_CANCELLED') NOT NULL,
    `debit_account` ENUM('GATEWAY_RECEIVABLE', 'CASH', 'SALES_REVENUE', 'GATEWAY_FEE_EXPENSE', 'CUSTOMER_CREDIT', 'TEACHER_SHARE_EXPENSE', 'TEACHER_PAYABLE') NOT NULL,
    `credit_account` ENUM('GATEWAY_RECEIVABLE', 'CASH', 'SALES_REVENUE', 'GATEWAY_FEE_EXPENSE', 'CUSTOMER_CREDIT', 'TEACHER_SHARE_EXPENSE', 'TEACHER_PAYABLE') NOT NULL,
    `teacher_id` CHAR(36) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
    `order_id` CHAR(36) NULL,
    `payment_id` CHAR(36) NULL,
    `refund_id` CHAR(36) NULL,
    `earning_id` CHAR(36) NULL,
    `payout_id` CHAR(36) NULL,
    `course_id` CHAR(36) NULL,
    `student_id` CHAR(36) NULL,
    `memo` VARCHAR(500) NULL,
    `actor_user_id` CHAR(36) NULL,
    `request_id` VARCHAR(64) NULL,
    `occurred_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `transaction_logs_txn_ref_key`(`txn_ref`),
    INDEX `transaction_logs_order_id_idx`(`order_id`),
    INDEX `transaction_logs_teacher_id_occurred_at_idx`(`teacher_id`, `occurred_at`),
    INDEX `transaction_logs_course_id_occurred_at_idx`(`course_id`, `occurred_at`),
    INDEX `transaction_logs_txn_type_occurred_at_idx`(`txn_type`, `occurred_at`),
    INDEX `transaction_logs_occurred_at_idx`(`occurred_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `analytics_events` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `event_uid` CHAR(36) NOT NULL,
    `event_name` VARCHAR(64) NOT NULL,
    `anonymous_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NULL,
    `session_id` CHAR(36) NULL,
    `touch_id` BIGINT UNSIGNED NULL,
    `course_id` CHAR(36) NULL,
    `node_id` CHAR(36) NULL,
    `page_path` VARCHAR(1000) NULL,
    `engaged_ms` INTEGER UNSIGNED NULL,
    `locale` ENUM('en', 'bn') NULL,
    `device_type` VARCHAR(16) NULL,
    `properties` JSON NULL,
    `occurred_at` DATETIME(3) NOT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `analytics_events_event_uid_key`(`event_uid`),
    INDEX `analytics_events_event_name_occurred_at_idx`(`event_name`, `occurred_at`),
    INDEX `analytics_events_course_id_event_name_occurred_at_idx`(`course_id`, `event_name`, `occurred_at`),
    INDEX `analytics_events_user_id_occurred_at_idx`(`user_id`, `occurred_at`),
    INDEX `analytics_events_anonymous_id_occurred_at_idx`(`anonymous_id`, `occurred_at`),
    INDEX `analytics_events_occurred_at_idx`(`occurred_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `search_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `query` VARCHAR(255) NOT NULL,
    `normalized_query` VARCHAR(255) NOT NULL,
    `locale` ENUM('en', 'bn') NULL,
    `result_count` INTEGER UNSIGNED NOT NULL,
    `clicked_course_id` CHAR(36) NULL,
    `anonymous_id` CHAR(36) NULL,
    `user_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `search_logs_normalized_query_created_at_idx`(`normalized_query`, `created_at`),
    INDEX `search_logs_result_count_created_at_idx`(`result_count`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ad_spend` (
    `id` CHAR(36) NOT NULL,
    `spend_date` DATE NOT NULL,
    `channel` ENUM('DIRECT', 'ORGANIC_SEARCH', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'LINKEDIN', 'GOOGLE_ADS', 'EMAIL', 'REFERRAL', 'OTHER') NOT NULL,
    `campaign` VARCHAR(150) NOT NULL DEFAULT '',
    `amount` DECIMAL(12, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
    `note` VARCHAR(500) NULL,
    `entered_by_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ad_spend_spend_date_channel_campaign_key`(`spend_date`, `channel`, `campaign`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `analytics_daily_source` (
    `day` DATE NOT NULL,
    `channel` ENUM('DIRECT', 'ORGANIC_SEARCH', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'LINKEDIN', 'GOOGLE_ADS', 'EMAIL', 'REFERRAL', 'OTHER') NOT NULL,
    `campaign` VARCHAR(150) NOT NULL DEFAULT '',
    `visits` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `unique_visitors` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `signups` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `checkouts` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `paid_orders` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `revenue` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
    `refunds` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
    `ad_spend` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`day`, `channel`, `campaign`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `analytics_daily_course` (
    `day` DATE NOT NULL,
    `course_id` CHAR(36) NOT NULL,
    `page_views` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `unique_visitors` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `engaged_seconds` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    `signups` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `checkouts` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `paid_orders` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `failed_payments` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `abandoned_checkouts` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `revenue` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
    `refunds` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
    `new_enrollments` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `completions` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `active_students` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `analytics_daily_course_course_id_day_idx`(`course_id`, `day`),
    PRIMARY KEY (`day`, `course_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `channel` ENUM('EMAIL', 'SMS') NOT NULL,
    `template` VARCHAR(64) NOT NULL,
    `locale` ENUM('en', 'bn') NOT NULL,
    `recipient` VARCHAR(254) NOT NULL,
    `user_id` CHAR(36) NULL,
    `dedupe_key` VARCHAR(150) NULL,
    `provider` VARCHAR(32) NOT NULL,
    `provider_message_id` VARCHAR(255) NULL,
    `status` ENUM('QUEUED', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED', 'SUPPRESSED') NOT NULL DEFAULT 'QUEUED',
    `attempts` TINYINT UNSIGNED NOT NULL DEFAULT 0,
    `last_error` VARCHAR(1000) NULL,
    `payload` JSON NULL,
    `queued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `sent_at` DATETIME(3) NULL,
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `notification_logs_dedupe_key_key`(`dedupe_key`),
    INDEX `notification_logs_user_id_queued_at_idx`(`user_id`, `queued_at`),
    INDEX `notification_logs_status_queued_at_idx`(`status`, `queued_at`),
    INDEX `notification_logs_provider_message_id_idx`(`provider_message_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_suppressions` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `channel` ENUM('EMAIL', 'SMS') NOT NULL,
    `address_normalized` VARCHAR(254) NOT NULL,
    `reason` VARCHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `notification_suppressions_channel_address_normalized_key`(`channel`, `address_normalized`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `outbox_events` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `aggregate_type` VARCHAR(32) NOT NULL,
    `aggregate_id` VARCHAR(64) NOT NULL,
    `event_type` VARCHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `dedupe_key` VARCHAR(150) NULL,
    `status` ENUM('PENDING', 'PUBLISHED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `attempts` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `last_error` VARCHAR(1000) NULL,
    `available_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `published_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `outbox_events_dedupe_key_key`(`dedupe_key`),
    INDEX `outbox_events_status_available_at_idx`(`status`, `available_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `occurred_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `table_name` VARCHAR(64) NOT NULL,
    `row_id` VARCHAR(64) NOT NULL,
    `operation` ENUM('INSERT', 'UPDATE', 'DELETE', 'SOFT_DELETE', 'RESTORE') NOT NULL,
    `app_action` VARCHAR(64) NULL,
    `course_id` CHAR(36) NULL,
    `target_user_id` CHAR(36) NULL,
    `changed_columns` JSON NULL,
    `old_values` JSON NULL,
    `new_values` JSON NULL,
    `actor_type` ENUM('USER', 'SYSTEM', 'DB_DIRECT') NOT NULL,
    `actor_user_id` CHAR(36) NULL,
    `actor_role` VARCHAR(32) NULL,
    `request_id` VARCHAR(64) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(500) NULL,
    `reason` VARCHAR(500) NULL,
    `source` VARCHAR(64) NULL,
    `db_user` VARCHAR(288) NOT NULL,
    `connection_id` BIGINT UNSIGNED NOT NULL,

    INDEX `audit_logs_table_name_row_id_id_idx`(`table_name`, `row_id`, `id`),
    INDEX `audit_logs_course_id_id_idx`(`course_id`, `id`),
    INDEX `audit_logs_actor_user_id_id_idx`(`actor_user_id`, `id`),
    INDEX `audit_logs_target_user_id_id_idx`(`target_user_id`, `id`),
    INDEX `audit_logs_occurred_at_idx`(`occurred_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_events` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `event_type` ENUM('SIGNUP', 'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOCKED_OUT', 'LOGOUT', 'TOKEN_REFRESHED', 'TOKEN_REUSE_DETECTED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_COMPLETED', 'PASSWORD_CHANGED', 'EMAIL_VERIFICATION_SENT', 'EMAIL_VERIFIED', 'EMAIL_CHANGED', 'OTP_SENT', 'OTP_FAILED') NOT NULL,
    `user_id` CHAR(36) NULL,
    `email_attempted` VARCHAR(254) NULL,
    `success` BOOLEAN NOT NULL,
    `failure_reason` VARCHAR(100) NULL,
    `session_id` CHAR(36) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `auth_events_user_id_created_at_idx`(`user_id`, `created_at`),
    INDEX `auth_events_email_attempted_created_at_idx`(`email_attempted`, `created_at`),
    INDEX `auth_events_ip_created_at_idx`(`ip`, `created_at`),
    INDEX `auth_events_event_type_created_at_idx`(`event_type`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payment_gateway_events` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `event_type` ENUM('INIT_REQUEST', 'INIT_RESPONSE', 'SUCCESS_REDIRECT', 'FAIL_REDIRECT', 'CANCEL_REDIRECT', 'IPN', 'VALIDATION_REQUEST', 'VALIDATION_RESPONSE', 'TRANSACTION_QUERY', 'REFUND_REQUEST', 'REFUND_RESPONSE', 'REFUND_QUERY') NOT NULL,
    `payment_id` CHAR(36) NULL,
    `tran_id` VARCHAR(64) NULL,
    `val_id` VARCHAR(100) NULL,
    `gateway_status` VARCHAR(32) NULL,
    `amount` DECIMAL(12, 2) NULL,
    `signature_valid` BOOLEAN NULL,
    `dedupe_key` CHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `http_status` SMALLINT UNSIGNED NULL,
    `ip` VARCHAR(45) NULL,
    `processing_outcome` ENUM('PENDING', 'PROCESSED', 'IGNORED_DUPLICATE', 'REJECTED_SIGNATURE', 'REJECTED_AMOUNT', 'ERROR') NOT NULL DEFAULT 'PENDING',
    `processing_error` VARCHAR(1000) NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processed_at` DATETIME(3) NULL,

    UNIQUE INDEX `payment_gateway_events_dedupe_key_key`(`dedupe_key`),
    INDEX `payment_gateway_events_tran_id_received_at_idx`(`tran_id`, `received_at`),
    INDEX `payment_gateway_events_payment_id_idx`(`payment_id`),
    INDEX `payment_gateway_events_processing_outcome_received_at_idx`(`processing_outcome`, `received_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `media_access_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `user_id` CHAR(36) NULL,
    `media_asset_id` CHAR(36) NOT NULL,
    `node_id` CHAR(36) NULL,
    `course_id` CHAR(36) NULL,
    `granted` BOOLEAN NOT NULL,
    `deny_reason` VARCHAR(64) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(500) NULL,
    `url_expires_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `media_access_logs_user_id_created_at_idx`(`user_id`, `created_at`),
    INDEX `media_access_logs_media_asset_id_created_at_idx`(`media_asset_id`, `created_at`),
    INDEX `media_access_logs_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `users` ADD CONSTRAINT `users_avatar_media_id_fkey` FOREIGN KEY (`avatar_media_id`) REFERENCES `media_assets`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `users` ADD CONSTRAINT `users_first_touch_id_fkey` FOREIGN KEY (`first_touch_id`) REFERENCES `attribution_touches`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `users` ADD CONSTRAINT `users_signup_touch_id_fkey` FOREIGN KEY (`signup_touch_id`) REFERENCES `attribution_touches`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `auth_sessions` ADD CONSTRAINT `auth_sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `verification_tokens` ADD CONSTRAINT `verification_tokens_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `attribution_touches` ADD CONSTRAINT `attribution_touches_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `courses` ADD CONSTRAINT `courses_course_admin_id_fkey` FOREIGN KEY (`course_admin_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `courses` ADD CONSTRAINT `courses_thumbnail_media_id_fkey` FOREIGN KEY (`thumbnail_media_id`) REFERENCES `media_assets`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `course_slug_redirects` ADD CONSTRAINT `course_slug_redirects_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `course_teachers` ADD CONSTRAINT `course_teachers_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `course_teachers` ADD CONSTRAINT `course_teachers_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `content_nodes` ADD CONSTRAINT `content_nodes_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `content_nodes` ADD CONSTRAINT `content_nodes_parent_id_fkey` FOREIGN KEY (`parent_id`) REFERENCES `content_nodes`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `content_revisions` ADD CONSTRAINT `content_revisions_node_id_course_id_fkey` FOREIGN KEY (`node_id`, `course_id`) REFERENCES `content_nodes`(`id`, `course_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `content_revisions` ADD CONSTRAINT `content_revisions_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `content_revisions` ADD CONSTRAINT `content_revisions_media_asset_id_fkey` FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `content_revision_attachments` ADD CONSTRAINT `content_revision_attachments_revision_id_fkey` FOREIGN KEY (`revision_id`) REFERENCES `content_revisions`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `content_revision_attachments` ADD CONSTRAINT `content_revision_attachments_media_asset_id_fkey` FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `media_assets` ADD CONSTRAINT `media_assets_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quizzes` ADD CONSTRAINT `quizzes_node_id_course_id_fkey` FOREIGN KEY (`node_id`, `course_id`) REFERENCES `content_nodes`(`id`, `course_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quizzes` ADD CONSTRAINT `quizzes_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_questions` ADD CONSTRAINT `quiz_questions_quiz_id_fkey` FOREIGN KEY (`quiz_id`) REFERENCES `quizzes`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_questions` ADD CONSTRAINT `quiz_questions_media_asset_id_fkey` FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_options` ADD CONSTRAINT `quiz_options_question_id_fkey` FOREIGN KEY (`question_id`) REFERENCES `quiz_questions`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_attempts` ADD CONSTRAINT `quiz_attempts_quiz_id_fkey` FOREIGN KEY (`quiz_id`) REFERENCES `quizzes`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_attempts` ADD CONSTRAINT `quiz_attempts_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_attempts` ADD CONSTRAINT `quiz_attempts_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_attempt_answers` ADD CONSTRAINT `quiz_attempt_answers_attempt_id_fkey` FOREIGN KEY (`attempt_id`) REFERENCES `quiz_attempts`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `quiz_attempt_answers` ADD CONSTRAINT `quiz_attempt_answers_question_id_fkey` FOREIGN KEY (`question_id`) REFERENCES `quiz_questions`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `enrollments` ADD CONSTRAINT `enrollments_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `enrollments` ADD CONSTRAINT `enrollments_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `enrollments` ADD CONSTRAINT `enrollments_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `enrollments` ADD CONSTRAINT `enrollments_last_node_id_fkey` FOREIGN KEY (`last_node_id`) REFERENCES `content_nodes`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `lesson_progress` ADD CONSTRAINT `lesson_progress_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `lesson_progress` ADD CONSTRAINT `lesson_progress_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `lesson_progress` ADD CONSTRAINT `lesson_progress_node_id_course_id_fkey` FOREIGN KEY (`node_id`, `course_id`) REFERENCES `content_nodes`(`id`, `course_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupons` ADD CONSTRAINT `coupons_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_coupon_id_fkey` FOREIGN KEY (`coupon_id`) REFERENCES `coupons`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_coupon_id_fkey` FOREIGN KEY (`coupon_id`) REFERENCES `coupons`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_attribution_touch_id_fkey` FOREIGN KEY (`attribution_touch_id`) REFERENCES `attribution_touches`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_payment_id_fkey` FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `course_revenue_shares` ADD CONSTRAINT `course_revenue_shares_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `course_revenue_shares` ADD CONSTRAINT `course_revenue_shares_teacher_id_fkey` FOREIGN KEY (`teacher_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `teacher_earnings` ADD CONSTRAINT `teacher_earnings_teacher_id_fkey` FOREIGN KEY (`teacher_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `teacher_earnings` ADD CONSTRAINT `teacher_earnings_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `teacher_earnings` ADD CONSTRAINT `teacher_earnings_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `teacher_earnings` ADD CONSTRAINT `teacher_earnings_refund_id_fkey` FOREIGN KEY (`refund_id`) REFERENCES `refunds`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `teacher_payouts` ADD CONSTRAINT `teacher_payouts_teacher_id_fkey` FOREIGN KEY (`teacher_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `analytics_daily_course` ADD CONSTRAINT `analytics_daily_course_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

