-- Staff view (D-055). No table changes.
-- Rules (prisma/sql/008_staff_view.sql)
-- Staff view (D-055): an enrollment opens lessons for students only. A teacher's old purchase of another
-- teacher's course stays on record but no longer opens it. Applied after 001…007 (replaces the 001 version).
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
  IF EXISTS (SELECT 1 FROM enrollments e JOIN users u ON u.id = e.user_id
              WHERE e.user_id = p_user AND e.course_id = v_course AND e.status = 'ACTIVE' AND u.role = 'STUDENT') THEN
    RETURN 'OK';
  END IF;
  RETURN 'NOT_ENROLLED';
END;
