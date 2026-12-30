-- Every value is computed from the row number: no random(), no now(). Loading the seed twice
-- gives the same rows, so tests may rely on them.
SET timezone = 'UTC';

INSERT INTO public.customers
  (external_id, email, name, country, vip, tags, preferences, birth_date, created_at, updated_at)
SELECT
  md5('customer ' || n)::uuid,
  'customer' || n || '@example.com',
  (ARRAY['Ada', 'Linus', 'Zoë', 'Grace', 'José', 'Alan', '小龍', 'Radia', 'Hedy', 'Søren'])[1 + n % 10]
    || ' '
    || (ARRAY['Lovelace', 'O''Brien', 'Hopper', 'Turing', 'Núñez', 'Liskov', '李'])[1 + n % 7],
  (ARRAY['FR', 'DE', 'US', 'GB', 'ES', 'IT', 'NL', 'SE'])[1 + n % 8],
  n % 9 = 0,
  CASE n % 4
    WHEN 0 THEN '{}'
    WHEN 1 THEN ARRAY['newsletter']
    WHEN 2 THEN ARRAY['newsletter', 'beta']
    ELSE ARRAY['needs, care', 'said "hi"']
  END,
  CASE WHEN n % 3 > 0 THEN
    jsonb_build_object('theme', (ARRAY['light', 'dark'])[1 + n % 2], 'emails', jsonb_build_object('weekly', n % 5 = 0))
  END,
  CASE WHEN n % 6 > 0 THEN date '1950-01-01' + n * 9 END,
  timestamptz '2025-01-01 08:00+00' + n * interval '4 hours',
  timestamptz '2025-01-01 08:00+00' + n * interval '4 hours'
FROM generate_series(1, 2000) AS n;

INSERT INTO public.products
  (sku, name, category, price, stock, handling_time, thumbnail, description)
SELECT
  'SKU-' || lpad(n::text, 3, '0'),
  (ARRAY['Mechanical keyboard', 'Headphones', 'USB-C cable', 'Desk lamp'])[1 + n % 4] || ' ' || n,
  (enum_range(NULL::public.product_category))[1 + n % 4],
  9.99 + (n * 37) % 240,
  (n * 53) % 400,
  (n % 5) * interval '1 day' + (n % 7) * interval '90 minutes',
  -- A PNG signature, then arbitrary bytes.
  CASE WHEN n % 3 > 0 THEN '\x89504e470d0a1a0a'::bytea || decode(md5('product ' || n), 'hex') END,
  CASE n % 4
    WHEN 0 THEN NULL
    WHEN 1 THEN ''
    ELSE E'First line\nSecond line of product ' || n
  END
FROM generate_series(1, 40) AS n;

CREATE TEMPORARY TABLE lines AS
SELECT
  o AS order_id,
  l AS line_number,
  p.id AS product_id,
  1 + (o * 3 + l) % 5 AS quantity,
  p.price AS unit_price
FROM generate_series(1, 20000) AS o
CROSS JOIN LATERAL generate_series(1, 1 + o % 4) AS l
JOIN public.products AS p ON p.id = 1 + (o * 7 + l * 11) % 40;

INSERT INTO public.orders
  (customer_id, status, total, currency, details, shipped_at, created_at, updated_at)
SELECT
  1 + (o.id * 17) % 2000,
  o.status,
  o.total,
  CASE WHEN o.id % 4 = 0 THEN 'USD' ELSE 'EUR' END,
  jsonb_build_object(
    'channel', (ARRAY['web', 'store', 'phone'])[1 + o.id % 3],
    'coupon', CASE WHEN o.id % 10 = 0 THEN 'WELCOME' END,
    'gift', o.id % 25 = 0
  ),
  CASE WHEN o.status IN ('shipped', 'refunded') THEN o.created_at + interval '2 days 3 hours' END,
  o.created_at,
  o.created_at
FROM (
  SELECT
    order_id AS id,
    (ARRAY['paid', 'shipped', 'paid', 'pending', 'shipped', 'refunded', 'paid', 'cancelled'])
      [1 + order_id % 8]::public.order_status AS status,
    sum(quantity * unit_price) AS total,
    timestamptz '2026-01-01 00:00+00' + order_id * interval '26 minutes' AS created_at
  FROM lines
  GROUP BY order_id
) AS o
ORDER BY o.id;

INSERT INTO public.order_items (order_id, product_id, quantity, unit_price)
SELECT order_id, product_id, quantity, unit_price
FROM lines
ORDER BY order_id, line_number;

INSERT INTO public.order_lines (order_id, line_number, product_id, quantity, unit_price)
SELECT order_id, line_number, product_id, quantity, unit_price
FROM lines
WHERE order_id <= 2000
ORDER BY order_id, line_number;

INSERT INTO public.order_line_returns (order_id, line_number, reason, returned_at)
SELECT
  order_id,
  line_number,
  CASE WHEN order_id % 20 > 0 THEN 'Damaged' END,
  timestamptz '2026-03-01 10:00+00' + order_id * interval '1 hour'
FROM lines
WHERE order_id <= 2000 AND order_id % 10 = 0 AND line_number = 1
ORDER BY order_id;

DROP TABLE lines;

-- Rows n and n + 50 are identical.
INSERT INTO public.newsletter_signups (email, source, signed_up_at)
SELECT
  CASE WHEN n % 50 > 0 THEN 'reader' || n % 50 || '@example.com' END,
  (ARRAY['footer', 'popup', NULL])[1 + n % 50 % 3],
  timestamptz '2026-02-01 12:00+00' + n % 50 * interval '1 day'
FROM generate_series(0, 99) AS n;

INSERT INTO public."Odd Names" ("Id", "order", "with space", "with ""quotes""", "été") VALUES
  (1, 'first', 'a b', 'say "hi"', 'août'),
  (2, 'second', NULL, '', '; DROP TABLE x; --');

INSERT INTO public.type_samples VALUES
  (
    1, 'typical', 42, 9000, 1.5, 2.25, 1234.5600, true, 'hello', 'short', '\xdeadbeef',
    '2026-02-28', '13:45:30.123456', '2026-02-28 13:45:30.123456', '2026-02-28 13:45:30.123456+00',
    '1 year 2 months 3 days 04:05:06.789', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    '{"b": 1,  "a": [true, null]}', '{"b": 1, "a": [true, null]}', '192.168.0.1/24', '[1,10)',
    'paid', 'ada@example.com', '{1,2,3}', '{one,two}', '{paid,shipped}'
  ),
  (
    2, 'null', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  ),
  (
    3, 'empty', 0, 0, 0, 0, 0, false, '', '', '', '1970-01-01', '00:00', '1970-01-01', '1970-01-01+00',
    '0', '00000000-0000-0000-0000-000000000000', '{}', '[]', '0.0.0.0', 'empty', 'pending', 'a@b',
    '{}', '{}', '{}'
  ),
  (
    4, 'largest', 32767, 9223372036854775807, 'Infinity', 'Infinity',
    12345678901234567890123456789.123456789, true, repeat('long text ', 1000), repeat('x', 20),
    decode(repeat('00ff', 2048), 'hex'), 'infinity', '24:00', 'infinity', 'infinity',
    '178000000 years', 'ffffffff-ffff-ffff-ffff-ffffffffffff', '{"n": 9007199254740993}',
    '{"n": 9007199254740993, "deep": {"deep": {"deep": [[[1]]]}}}', 'ffff::ffff', '(,)', 'cancelled',
    'largest@example.com', '{{1,2},{3,4}}', '{NULL,"NULL","",a b,"c,d","e\"f","g\\h"}', '{NULL}'
  ),
  (
    5, 'smallest', -32768, -9223372036854775808, '-Infinity', 'NaN', 'NaN', false,
    E'tab\there\nnew line\r\n🎉 family 👩‍👩‍👧 日本語 é العربية', E'\\N', '\x00', '4713-01-01 BC', '00:00:00.000001',
    '-infinity', '-infinity', '-1 year -2 days +03:04:05', '00000000-0000-0000-0000-000000000001',
    'null', '"text"', '::', '(,0)', 'pending', 'smallest@example.com', '[0:1]={-1,NULL}',
    ARRAY[E'line\nbreak', '{}', ' '], '{pending,cancelled}'
  );

INSERT INTO audit.events (happened_at, actor, action, entity_id, payload)
SELECT
  timestamptz '2026-01-01 00:00+00' + n * interval '31 seconds',
  CASE WHEN n % 11 > 0 THEN 'user' || n % 500 END,
  (ARRAY['order.created', 'order.paid', 'order.shipped', 'customer.login', 'product.viewed'])[1 + n % 5],
  1 + (n::bigint * 7919) % 20000,
  CASE WHEN n % 10 = 0 THEN jsonb_build_object('attempt', n % 3) END
FROM generate_series(1, 1000000) AS n;
