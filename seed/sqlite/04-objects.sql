-- Runs after the rows are there, so that triggers do not fire for the seed and indexes build faster.
CREATE INDEX orders_customer_id_idx ON orders (customer_id);
CREATE INDEX orders_created_at_idx ON orders (created_at DESC);
CREATE INDEX orders_pending_idx ON orders (created_at) WHERE status = 'pending';
CREATE INDEX customers_lower_name_idx ON customers (lower(name));
CREATE INDEX order_items_order_id_idx ON order_items (order_id);
CREATE INDEX events_happened_at_idx ON events (happened_at);

CREATE VIEW v_monthly_revenue AS
SELECT
  strftime('%Y-%m', created_at) AS month,
  count(*) AS orders,
  round(sum(total), 2) AS revenue
FROM orders
WHERE status IN ('paid', 'shipped')
GROUP BY 1
ORDER BY 1;

-- A search in the names of the products, whose rows SQLite keeps in tables of its own.
CREATE VIRTUAL TABLE product_search USING fts5 (name, description, content = '');
INSERT INTO product_search (rowid, name, description) SELECT id, name, description FROM products;

-- Neither trigger can start the other again: SQLite leaves that off unless it is asked for.
CREATE TRIGGER customers_set_updated_at AFTER UPDATE ON customers
BEGIN
  UPDATE customers SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;
CREATE TRIGGER orders_set_updated_at AFTER UPDATE ON orders
BEGIN
  UPDATE orders SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TRIGGER orders_record_insert AFTER INSERT ON orders
BEGIN
  INSERT INTO events (action, entity_id, payload)
  VALUES ('order.insert', NEW.id, json_object('status', NEW.status, 'total', NEW.total));
END;
CREATE TRIGGER orders_record_update AFTER UPDATE OF status, total ON orders
BEGIN
  INSERT INTO events (action, entity_id, payload)
  VALUES ('order.update', NEW.id, json_object('status', NEW.status, 'total', NEW.total));
END;
CREATE TRIGGER orders_record_delete AFTER DELETE ON orders
BEGIN
  INSERT INTO events (action, entity_id, payload)
  VALUES ('order.delete', OLD.id, json_object('status', OLD.status, 'total', OLD.total));
END;

-- What the planner and the number of rows of a table in the Schema panel are read from.
ANALYZE;
