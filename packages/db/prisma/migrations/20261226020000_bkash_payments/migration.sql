-- Manual bKash payments (D-059): how a payment was made, and the number the student paid from.
-- 1. DDL (prisma migrate diff from the previous schema). Existing payments came through the gateway.
-- AlterTable
ALTER TABLE `payments` ADD COLUMN `method` ENUM('SSLCOMMERZ', 'BKASH') NOT NULL DEFAULT 'SSLCOMMERZ',
    ADD COLUMN `payer_account` VARCHAR(20) NULL;

-- 2. Rules (prisma/sql/010_bkash_payments.sql)
-- Manual bKash payments (D-059): an order stays open while a payment waits for an admin, however long that takes.
-- Applied after 001…009 (replaces the 001 version).
CREATE OR REPLACE VIEW v_orders_to_expire AS
SELECT id, order_no, user_id, course_id, expires_at FROM orders o
 WHERE status = 'PENDING' AND expires_at <= UTC_TIMESTAMP(3)
   AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'ON_HOLD');

-- 3. Audit triggers of `payments` regenerated (prisma/sql/002_audit_triggers.sql)
-- ----- payments --------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_audit_payments_ai;
CREATE TRIGGER trg_audit_payments_ai AFTER INSERT ON payments FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (occurred_at, table_name, row_id, operation, app_action, course_id, target_user_id,
                          changed_columns, old_values, new_values, actor_type, actor_user_id, actor_role,
                          request_id, ip, user_agent, reason, source, db_user, connection_id)
  VALUES (UTC_TIMESTAMP(3), 'payments', NEW.id, 'INSERT', LEFT(@app_action, 64), (SELECT course_id FROM orders WHERE id = NEW.order_id), (SELECT user_id FROM orders WHERE id = NEW.order_id),
          NULL, NULL, JSON_OBJECT('id', NEW.id,
                     'order_id', NEW.order_id,
                     'tran_id', NEW.tran_id,
                     'amount', NEW.amount,
                     'currency', NEW.currency,
                     'status', NEW.status,
                     'method', NEW.method,
                     'payer_account', NEW.payer_account,
                     'gateway_session_key', NEW.gateway_session_key,
                     'val_id', NEW.val_id,
                     'bank_tran_id', NEW.bank_tran_id,
                     'validated_amount', NEW.validated_amount,
                     'validated_currency', NEW.validated_currency,
                     'store_amount', NEW.store_amount,
                     'card_type', NEW.card_type,
                     'card_brand', NEW.card_brand,
                     'card_issuer', NEW.card_issuer,
                     'risk_level', NEW.risk_level,
                     'risk_title', NEW.risk_title,
                     'failure_reason', NEW.failure_reason,
                     'requires_review', NEW.requires_review,
                     'review_note', NEW.review_note,
                     'reviewed_by_id', NEW.reviewed_by_id,
                     'reviewed_at', NEW.reviewed_at,
                     'initiated_at', NEW.initiated_at,
                     'validated_at', NEW.validated_at,
                     'failed_at', NEW.failed_at,
                     'created_at', NEW.created_at),
          CASE WHEN @app_actor_id IS NOT NULL THEN 'USER' WHEN @app_source IS NOT NULL THEN 'SYSTEM' ELSE 'DB_DIRECT' END,
          LEFT(@app_actor_id, 36), LEFT(@app_actor_role, 32), LEFT(@app_request_id, 64), LEFT(@app_ip, 45),
          LEFT(@app_user_agent, 500), LEFT(@app_reason, 500), LEFT(@app_source, 64), USER(), CONNECTION_ID());
END;

DROP TRIGGER IF EXISTS trg_audit_payments_au;
CREATE TRIGGER trg_audit_payments_au AFTER UPDATE ON payments FOR EACH ROW
BEGIN
  DECLARE v_old JSON DEFAULT JSON_OBJECT();
  DECLARE v_new JSON DEFAULT JSON_OBJECT();
  DECLARE v_cols JSON DEFAULT JSON_ARRAY();
  IF NOT (OLD.id <=> NEW.id) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'id'),
        v_old = JSON_SET(v_old, '$.id', OLD.id),
        v_new = JSON_SET(v_new, '$.id', NEW.id);
  END IF;
  IF NOT (OLD.order_id <=> NEW.order_id) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'order_id'),
        v_old = JSON_SET(v_old, '$.order_id', OLD.order_id),
        v_new = JSON_SET(v_new, '$.order_id', NEW.order_id);
  END IF;
  IF NOT (OLD.tran_id <=> NEW.tran_id) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'tran_id'),
        v_old = JSON_SET(v_old, '$.tran_id', OLD.tran_id),
        v_new = JSON_SET(v_new, '$.tran_id', NEW.tran_id);
  END IF;
  IF NOT (OLD.amount <=> NEW.amount) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'amount'),
        v_old = JSON_SET(v_old, '$.amount', OLD.amount),
        v_new = JSON_SET(v_new, '$.amount', NEW.amount);
  END IF;
  IF NOT (OLD.currency <=> NEW.currency) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'currency'),
        v_old = JSON_SET(v_old, '$.currency', OLD.currency),
        v_new = JSON_SET(v_new, '$.currency', NEW.currency);
  END IF;
  IF NOT (OLD.status <=> NEW.status) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'status'),
        v_old = JSON_SET(v_old, '$.status', OLD.status),
        v_new = JSON_SET(v_new, '$.status', NEW.status);
  END IF;
  IF NOT (OLD.method <=> NEW.method) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'method'),
        v_old = JSON_SET(v_old, '$.method', OLD.method),
        v_new = JSON_SET(v_new, '$.method', NEW.method);
  END IF;
  IF NOT (OLD.payer_account <=> NEW.payer_account) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'payer_account'),
        v_old = JSON_SET(v_old, '$.payer_account', OLD.payer_account),
        v_new = JSON_SET(v_new, '$.payer_account', NEW.payer_account);
  END IF;
  IF NOT (OLD.gateway_session_key <=> NEW.gateway_session_key) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'gateway_session_key'),
        v_old = JSON_SET(v_old, '$.gateway_session_key', OLD.gateway_session_key),
        v_new = JSON_SET(v_new, '$.gateway_session_key', NEW.gateway_session_key);
  END IF;
  IF NOT (OLD.val_id <=> NEW.val_id) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'val_id'),
        v_old = JSON_SET(v_old, '$.val_id', OLD.val_id),
        v_new = JSON_SET(v_new, '$.val_id', NEW.val_id);
  END IF;
  IF NOT (OLD.bank_tran_id <=> NEW.bank_tran_id) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'bank_tran_id'),
        v_old = JSON_SET(v_old, '$.bank_tran_id', OLD.bank_tran_id),
        v_new = JSON_SET(v_new, '$.bank_tran_id', NEW.bank_tran_id);
  END IF;
  IF NOT (OLD.validated_amount <=> NEW.validated_amount) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'validated_amount'),
        v_old = JSON_SET(v_old, '$.validated_amount', OLD.validated_amount),
        v_new = JSON_SET(v_new, '$.validated_amount', NEW.validated_amount);
  END IF;
  IF NOT (OLD.validated_currency <=> NEW.validated_currency) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'validated_currency'),
        v_old = JSON_SET(v_old, '$.validated_currency', OLD.validated_currency),
        v_new = JSON_SET(v_new, '$.validated_currency', NEW.validated_currency);
  END IF;
  IF NOT (OLD.store_amount <=> NEW.store_amount) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'store_amount'),
        v_old = JSON_SET(v_old, '$.store_amount', OLD.store_amount),
        v_new = JSON_SET(v_new, '$.store_amount', NEW.store_amount);
  END IF;
  IF NOT (OLD.card_type <=> NEW.card_type) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'card_type'),
        v_old = JSON_SET(v_old, '$.card_type', OLD.card_type),
        v_new = JSON_SET(v_new, '$.card_type', NEW.card_type);
  END IF;
  IF NOT (OLD.card_brand <=> NEW.card_brand) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'card_brand'),
        v_old = JSON_SET(v_old, '$.card_brand', OLD.card_brand),
        v_new = JSON_SET(v_new, '$.card_brand', NEW.card_brand);
  END IF;
  IF NOT (OLD.card_issuer <=> NEW.card_issuer) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'card_issuer'),
        v_old = JSON_SET(v_old, '$.card_issuer', OLD.card_issuer),
        v_new = JSON_SET(v_new, '$.card_issuer', NEW.card_issuer);
  END IF;
  IF NOT (OLD.risk_level <=> NEW.risk_level) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'risk_level'),
        v_old = JSON_SET(v_old, '$.risk_level', OLD.risk_level),
        v_new = JSON_SET(v_new, '$.risk_level', NEW.risk_level);
  END IF;
  IF NOT (OLD.risk_title <=> NEW.risk_title) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'risk_title'),
        v_old = JSON_SET(v_old, '$.risk_title', OLD.risk_title),
        v_new = JSON_SET(v_new, '$.risk_title', NEW.risk_title);
  END IF;
  IF NOT (OLD.failure_reason <=> NEW.failure_reason) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'failure_reason'),
        v_old = JSON_SET(v_old, '$.failure_reason', OLD.failure_reason),
        v_new = JSON_SET(v_new, '$.failure_reason', NEW.failure_reason);
  END IF;
  IF NOT (OLD.requires_review <=> NEW.requires_review) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'requires_review'),
        v_old = JSON_SET(v_old, '$.requires_review', OLD.requires_review),
        v_new = JSON_SET(v_new, '$.requires_review', NEW.requires_review);
  END IF;
  IF NOT (OLD.review_note <=> NEW.review_note) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'review_note'),
        v_old = JSON_SET(v_old, '$.review_note', OLD.review_note),
        v_new = JSON_SET(v_new, '$.review_note', NEW.review_note);
  END IF;
  IF NOT (OLD.reviewed_by_id <=> NEW.reviewed_by_id) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'reviewed_by_id'),
        v_old = JSON_SET(v_old, '$.reviewed_by_id', OLD.reviewed_by_id),
        v_new = JSON_SET(v_new, '$.reviewed_by_id', NEW.reviewed_by_id);
  END IF;
  IF NOT (OLD.reviewed_at <=> NEW.reviewed_at) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'reviewed_at'),
        v_old = JSON_SET(v_old, '$.reviewed_at', OLD.reviewed_at),
        v_new = JSON_SET(v_new, '$.reviewed_at', NEW.reviewed_at);
  END IF;
  IF NOT (OLD.initiated_at <=> NEW.initiated_at) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'initiated_at'),
        v_old = JSON_SET(v_old, '$.initiated_at', OLD.initiated_at),
        v_new = JSON_SET(v_new, '$.initiated_at', NEW.initiated_at);
  END IF;
  IF NOT (OLD.validated_at <=> NEW.validated_at) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'validated_at'),
        v_old = JSON_SET(v_old, '$.validated_at', OLD.validated_at),
        v_new = JSON_SET(v_new, '$.validated_at', NEW.validated_at);
  END IF;
  IF NOT (OLD.failed_at <=> NEW.failed_at) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'failed_at'),
        v_old = JSON_SET(v_old, '$.failed_at', OLD.failed_at),
        v_new = JSON_SET(v_new, '$.failed_at', NEW.failed_at);
  END IF;
  IF NOT (OLD.created_at <=> NEW.created_at) THEN
    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', 'created_at'),
        v_old = JSON_SET(v_old, '$.created_at', OLD.created_at),
        v_new = JSON_SET(v_new, '$.created_at', NEW.created_at);
  END IF;
  IF JSON_LENGTH(v_cols) > 0 THEN
    INSERT INTO audit_logs (occurred_at, table_name, row_id, operation, app_action, course_id, target_user_id,
                            changed_columns, old_values, new_values, actor_type, actor_user_id, actor_role,
                            request_id, ip, user_agent, reason, source, db_user, connection_id)
    VALUES (UTC_TIMESTAMP(3), 'payments', NEW.id, 'UPDATE', LEFT(@app_action, 64), (SELECT course_id FROM orders WHERE id = NEW.order_id), (SELECT user_id FROM orders WHERE id = NEW.order_id),
            v_cols, v_old, v_new,
            CASE WHEN @app_actor_id IS NOT NULL THEN 'USER' WHEN @app_source IS NOT NULL THEN 'SYSTEM' ELSE 'DB_DIRECT' END,
            LEFT(@app_actor_id, 36), LEFT(@app_actor_role, 32), LEFT(@app_request_id, 64), LEFT(@app_ip, 45),
            LEFT(@app_user_agent, 500), LEFT(@app_reason, 500), LEFT(@app_source, 64), USER(), CONNECTION_ID());
  END IF;
END;

DROP TRIGGER IF EXISTS trg_audit_payments_ad;
CREATE TRIGGER trg_audit_payments_ad AFTER DELETE ON payments FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (occurred_at, table_name, row_id, operation, app_action, course_id, target_user_id,
                          changed_columns, old_values, new_values, actor_type, actor_user_id, actor_role,
                          request_id, ip, user_agent, reason, source, db_user, connection_id)
  VALUES (UTC_TIMESTAMP(3), 'payments', OLD.id, 'DELETE', LEFT(@app_action, 64), (SELECT course_id FROM orders WHERE id = OLD.order_id), (SELECT user_id FROM orders WHERE id = OLD.order_id),
          NULL, JSON_OBJECT('id', OLD.id,
                     'order_id', OLD.order_id,
                     'tran_id', OLD.tran_id,
                     'amount', OLD.amount,
                     'currency', OLD.currency,
                     'status', OLD.status,
                     'method', OLD.method,
                     'payer_account', OLD.payer_account,
                     'gateway_session_key', OLD.gateway_session_key,
                     'val_id', OLD.val_id,
                     'bank_tran_id', OLD.bank_tran_id,
                     'validated_amount', OLD.validated_amount,
                     'validated_currency', OLD.validated_currency,
                     'store_amount', OLD.store_amount,
                     'card_type', OLD.card_type,
                     'card_brand', OLD.card_brand,
                     'card_issuer', OLD.card_issuer,
                     'risk_level', OLD.risk_level,
                     'risk_title', OLD.risk_title,
                     'failure_reason', OLD.failure_reason,
                     'requires_review', OLD.requires_review,
                     'review_note', OLD.review_note,
                     'reviewed_by_id', OLD.reviewed_by_id,
                     'reviewed_at', OLD.reviewed_at,
                     'initiated_at', OLD.initiated_at,
                     'validated_at', OLD.validated_at,
                     'failed_at', OLD.failed_at,
                     'created_at', OLD.created_at), NULL,
          CASE WHEN @app_actor_id IS NOT NULL THEN 'USER' WHEN @app_source IS NOT NULL THEN 'SYSTEM' ELSE 'DB_DIRECT' END,
          LEFT(@app_actor_id, 36), LEFT(@app_actor_role, 32), LEFT(@app_request_id, 64), LEFT(@app_ip, 45),
          LEFT(@app_user_agent, 500), LEFT(@app_reason, 500), LEFT(@app_source, 64), USER(), CONNECTION_ID());
END;

