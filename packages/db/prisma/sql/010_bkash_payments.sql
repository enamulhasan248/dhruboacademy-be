-- Manual bKash payments (D-059): an order stays open while a payment waits for an admin, however long that takes.
-- Applied after 001…009 (replaces the 001 version).
CREATE OR REPLACE VIEW v_orders_to_expire AS
SELECT id, order_no, user_id, course_id, expires_at FROM orders o
 WHERE status = 'PENDING' AND expires_at <= UTC_TIMESTAMP(3)
   AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'ON_HOLD');
