-- Runs after the data, so that triggers do not fire for the seed and indexes build faster.
CREATE INDEX orders_customer_id_idx ON public.orders (customer_id);
CREATE INDEX orders_created_at_idx ON public.orders (created_at DESC);
CREATE INDEX orders_pending_idx ON public.orders (created_at) WHERE status = 'pending';
CREATE INDEX customers_lower_name_idx ON public.customers (lower(name));
CREATE INDEX order_items_order_id_idx ON public.order_items (order_id);
CREATE INDEX events_happened_at_idx ON audit.events (happened_at);

CREATE VIEW public.v_monthly_revenue AS
SELECT
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
  count(*) AS orders,
  sum(total) AS revenue
FROM public.orders
WHERE status IN ('paid', 'shipped')
GROUP BY 1
ORDER BY 1;

CREATE MATERIALIZED VIEW public.mv_product_sales AS
SELECT
  p.id AS product_id,
  p.name,
  sum(i.quantity) AS units,
  sum(i.line_total) AS revenue
FROM public.products AS p
JOIN public.order_items AS i ON i.product_id = p.id
GROUP BY p.id;
CREATE UNIQUE INDEX mv_product_sales_product_id_idx ON public.mv_product_sales (product_id);

CREATE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE FUNCTION audit.record_order_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit.events (actor, action, entity_id, payload)
  VALUES (
    session_user,
    'order.' || lower(TG_OP),
    coalesce(NEW.id, OLD.id),
    jsonb_build_object('old', to_jsonb(OLD), 'new', to_jsonb(NEW))
  );
  RETURN NULL;
END
$$;

CREATE TRIGGER customers_set_updated_at BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER orders_set_updated_at BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER orders_record_change AFTER INSERT OR UPDATE OR DELETE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION audit.record_order_change();

VACUUM ANALYZE;
