-- Runs after the rows are there, so that triggers do not fire for the seed and the index builds faster.
CREATE INDEX events_happened_at_idx ON `audit`.events (happened_at);

-- In the time zone of the session, which is UTC on the development servers.
CREATE VIEW v_monthly_revenue AS
SELECT
  date_format(created_at, '%Y-%m') AS month,
  count(*) AS orders,
  sum(total) AS revenue
FROM orders
WHERE status IN ('paid', 'shipped')
GROUP BY date_format(created_at, '%Y-%m')
ORDER BY month;

-- customers has ON UPDATE CURRENT_TIMESTAMP instead: both ways exist in the databases of users.
CREATE TRIGGER orders_set_updated_at BEFORE UPDATE ON orders
  FOR EACH ROW SET NEW.updated_at = CURRENT_TIMESTAMP;

CREATE TRIGGER orders_record_insert AFTER INSERT ON orders
  FOR EACH ROW INSERT INTO `audit`.events (actor, action, entity_id, payload)
  VALUES (
    session_user(), 'order.insert', NEW.id,
    json_object('old', NULL, 'new', json_object('status', NEW.status, 'total', NEW.total))
  );
CREATE TRIGGER orders_record_update AFTER UPDATE ON orders
  FOR EACH ROW INSERT INTO `audit`.events (actor, action, entity_id, payload)
  VALUES (
    session_user(), 'order.update', NEW.id,
    json_object(
      'old', json_object('status', OLD.status, 'total', OLD.total),
      'new', json_object('status', NEW.status, 'total', NEW.total)
    )
  );
CREATE TRIGGER orders_record_delete AFTER DELETE ON orders
  FOR EACH ROW INSERT INTO `audit`.events (actor, action, entity_id, payload)
  VALUES (
    session_user(), 'order.delete', OLD.id,
    json_object('old', json_object('status', OLD.status, 'total', OLD.total), 'new', NULL)
  );
