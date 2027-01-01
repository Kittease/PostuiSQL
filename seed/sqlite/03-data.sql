-- The values of seed/03-data.sql, computed from the row number in the same way: no random(), no now().
-- Loading the seed twice gives the same rows, so tests may rely on them.
--
-- `md5` is a function that scripts/sqlite.ts gives to SQLite, which has none. An operation beside `||`
-- needs parentheses: SQLite reads `a * b || c` as `a * (b || c)`.
CREATE TEMPORARY TABLE numbers (n INTEGER PRIMARY KEY);
INSERT INTO numbers
WITH RECURSIVE counted(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counted LIMIT 1000000)
SELECT n FROM counted;

-- The lists that the values are taken from, by their place.
CREATE TEMPORARY TABLE words (list text, place integer, word text, PRIMARY KEY (list, place));
INSERT INTO words
SELECT lists.column1, items.key, items.value
FROM (VALUES
  ('first', '["Ada","Linus","Zoë","Grace","José","Alan","小龍","Radia","Hedy","Søren"]'),
  ('last', '["Lovelace","O''Brien","Hopper","Turing","Núñez","Liskov","李"]'),
  ('country', '["FR","DE","US","GB","ES","IT","NL","SE"]'),
  ('product', '["Mechanical keyboard","Headphones","USB-C cable","Desk lamp"]'),
  ('category', '["input","audio","cables","desk"]'),
  ('status', '["paid","shipped","paid","pending","shipped","refunded","paid","cancelled"]'),
  ('channel', '["web","store","phone"]'),
  ('action', '["order.created","order.paid","order.shipped","customer.login","product.viewed"]')
) AS lists, json_each(lists.column2) AS items;

INSERT INTO customers
  (id, external_id, email, name, country, vip, tags, preferences, birth_date, created_at, updated_at)
SELECT
  n,
  substr(hash, 1, 8) || '-' || substr(hash, 9, 4) || '-' || substr(hash, 13, 4) || '-'
    || substr(hash, 17, 4) || '-' || substr(hash, 21),
  'customer' || n || '@example.com',
  (SELECT word FROM words WHERE list = 'first' AND place = n % 10)
    || ' ' || (SELECT word FROM words WHERE list = 'last' AND place = n % 7),
  (SELECT word FROM words WHERE list = 'country' AND place = n % 8),
  n % 9 = 0,
  CASE n % 4
    WHEN 0 THEN '[]'
    WHEN 1 THEN '["newsletter"]'
    WHEN 2 THEN '["newsletter", "beta"]'
    ELSE '["needs, care", "said \"hi\""]'
  END,
  CASE WHEN n % 3 > 0 THEN
    '{"theme": "' || iif(n % 2 = 0, 'light', 'dark')
      || '", "emails": {"weekly": ' || iif(n % 5 = 0, 'true', 'false') || '}}'
  END,
  CASE WHEN n % 6 > 0 THEN date('1950-01-01', (n * 9) || ' days') END,
  datetime('2025-01-01 08:00:00', (n * 4) || ' hours'),
  datetime('2025-01-01 08:00:00', (n * 4) || ' hours')
FROM (SELECT n, md5('customer ' || n) AS hash FROM numbers WHERE n <= 2000);

INSERT INTO products
  (id, sku, name, category, price, stock, handling_time, thumbnail, description)
SELECT
  n,
  printf('SKU-%03d', n),
  (SELECT word FROM words WHERE list = 'product' AND place = n % 4) || ' ' || n,
  (SELECT word FROM words WHERE list = 'category' AND place = n % 4),
  round(9.99 + (n * 37) % 240, 2),
  (n * 53) % 400,
  printf(
    '%02d:%02d:00',
    ((n % 5) * 1440 + (n % 7) * 90) / 60,
    ((n % 5) * 1440 + (n % 7) * 90) % 60
  ),
  -- A PNG signature, then arbitrary bytes.
  CASE WHEN n % 3 > 0 THEN unhex('89504e470d0a1a0a' || md5('product ' || n)) END,
  CASE n % 4
    WHEN 0 THEN NULL
    WHEN 1 THEN ''
    ELSE 'First line' || char(10) || 'Second line of product ' || n
  END
FROM numbers
WHERE n <= 40;

CREATE TEMPORARY TABLE lines_of_orders (
  order_id integer NOT NULL,
  line_number integer NOT NULL,
  product_id integer NOT NULL,
  quantity integer NOT NULL,
  unit_price decimal(10, 2) NOT NULL,
  PRIMARY KEY (order_id, line_number)
) WITHOUT ROWID;
INSERT INTO lines_of_orders
SELECT o.n, l.n, p.id, 1 + (o.n * 3 + l.n) % 5, p.price
FROM numbers AS o
JOIN numbers AS l ON l.n <= 1 + o.n % 4
JOIN products AS p ON p.id = 1 + (o.n * 7 + l.n * 11) % 40
WHERE o.n <= 20000;

INSERT INTO orders
  (id, customer_id, status, total, currency, details, shipped_at, created_at, updated_at)
SELECT
  id,
  1 + (id * 17) % 2000,
  status,
  total,
  iif(id % 4 = 0, 'USD', 'EUR'),
  '{"gift": ' || iif(id % 25 = 0, 'true', 'false')
    || ', "coupon": ' || iif(id % 10 = 0, '"WELCOME"', 'null')
    || ', "channel": "' || (SELECT word FROM words WHERE list = 'channel' AND place = id % 3)
    || '"}',
  CASE WHEN status IN ('shipped', 'refunded') THEN datetime(created_at, '51 hours') END,
  created_at,
  created_at
FROM (
  SELECT
    order_id AS id,
    (SELECT word FROM words WHERE list = 'status' AND place = order_id % 8) AS status,
    round(sum(quantity * unit_price), 2) AS total,
    datetime('2026-01-01 00:00:00', (order_id * 26) || ' minutes') AS created_at
  FROM lines_of_orders
  GROUP BY order_id
);

INSERT INTO order_items (id, order_id, product_id, quantity, unit_price)
SELECT row_number() OVER (ORDER BY order_id, line_number), order_id, product_id, quantity, unit_price
FROM lines_of_orders;

INSERT INTO order_lines (order_id, line_number, product_id, quantity, unit_price)
SELECT order_id, line_number, product_id, quantity, unit_price
FROM lines_of_orders
WHERE order_id <= 2000;

INSERT INTO order_line_returns (id, order_id, line_number, reason, returned_at)
SELECT
  row_number() OVER (ORDER BY order_id),
  order_id,
  line_number,
  CASE WHEN order_id % 20 > 0 THEN 'Damaged' END,
  datetime('2026-03-01 10:00:00', order_id || ' hours')
FROM lines_of_orders
WHERE order_id <= 2000 AND order_id % 10 = 0 AND line_number = 1;

-- Rows n and n + 50 are identical.
INSERT INTO newsletter_signups (email, source, signed_up_at)
SELECT
  CASE WHEN n % 50 > 0 THEN 'reader' || (n % 50) || '@example.com' END,
  CASE n % 50 % 3 WHEN 0 THEN 'footer' WHEN 1 THEN 'popup' END,
  datetime('2026-02-01 12:00:00', (n % 50) || ' days')
FROM (SELECT n - 1 AS n FROM numbers WHERE n <= 100)
ORDER BY n;

INSERT INTO "Odd Names" VALUES
  (1, 'first', 'a b', 'say "hi"', 'août'),
  (2, 'second', NULL, '', '; DROP TABLE x; --');

INSERT INTO type_samples VALUES
  (
    1, 'typical', 42, 2.25, 1234.56, true, 'hello', 'short', x'deadbeef', '2026-02-28',
    '2026-02-28 13:45:30.123', '{"a": [true, null], "b": 1}', 'anything'
  ),
  (2, 'null', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
  (
    3, 'empty', 0, 0.0, 0, false, '', '', x'', '1970-01-01', '1970-01-01 00:00:00', '{}', ''
  ),
  (
    4, 'largest', 9223372036854775807, 1.7976931348623157e308, 9223372036854775807, true,
    replace(printf('%1000s', ''), ' ', 'long text '), 'longer than twenty characters',
    unhex(replace(printf('%2048s', ''), ' ', '00ff')), '9999-12-31', '9999-12-31 23:59:59.999',
    '{"n": 9007199254740993, "deep": {"deep": {"deep": [[[1]]]}}}', 9007199254740993
  ),
  (
    5, 'smallest', -9223372036854775808, -1.7976931348623157e308, -0.000000001, false,
    'tab' || char(9) || 'here' || char(10) || 'new line' || char(13, 10)
      || '🎉 family 👩‍👩‍👧 日本語 é العربية',
    '\N', x'00', '0000-01-01', '0000-01-01 00:00:00', '"text"', -1.5
  ),
  -- A column takes what does not look like its type.
  (
    6, 'another class', 'twelve', 'n/a', x'00ff', 'yes', 12, 3.5, 'text', 20260228, 1772286330,
    'not json', x'cafe'
  );

INSERT INTO strict_samples VALUES
  (1, 42, 2.25, 'hello', x'deadbeef', '42'),
  (2, NULL, NULL, NULL, NULL, 42);

INSERT INTO events (id, happened_at, actor, action, entity_id, payload)
SELECT
  n,
  datetime('2026-01-01 00:00:00', (n * 31) || ' seconds'),
  CASE WHEN n % 11 > 0 THEN 'user' || (n % 500) END,
  (SELECT word FROM words WHERE list = 'action' AND place = n % 5),
  1 + (n * 7919) % 20000,
  CASE WHEN n % 10 = 0 THEN '{"attempt": ' || (n % 3) || '}' END
FROM numbers;

DROP TABLE lines_of_orders;
DROP TABLE words;
DROP TABLE numbers;
