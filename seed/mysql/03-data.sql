-- The values of seed/03-data.sql, computed from the row number in the same way: no rand(), no now().
-- Loading the seed twice gives the same rows, so tests may rely on them.
--
-- JSON is written in the order and with the spaces that MySQL gives it, because MariaDB keeps the
-- text as it is: both then show the same.
SET time_zone = '+00:00';

CREATE TEMPORARY TABLE numbers (n int NOT NULL PRIMARY KEY);
INSERT INTO numbers
WITH digits AS (
  SELECT 0 AS d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4
  UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9
)
SELECT 1 + a.d + 10 * b.d + 100 * c.d + 1000 * d.d + 10000 * e.d + 100000 * f.d
FROM digits AS a, digits AS b, digits AS c, digits AS d, digits AS e, digits AS f;

INSERT INTO customers
  (id, external_id, email, name, country, vip, tags, preferences, birth_date, created_at, updated_at)
SELECT
  n,
  insert(insert(insert(insert(md5(concat('customer ', n)), 21, 0, '-'), 17, 0, '-'), 13, 0, '-'), 9, 0, '-'),
  concat('customer', n, '@example.com'),
  concat(
    elt(1 + n % 10, 'Ada', 'Linus', 'Zoë', 'Grace', 'José', 'Alan', '小龍', 'Radia', 'Hedy', 'Søren'),
    ' ',
    elt(1 + n % 7, 'Lovelace', 'O''Brien', 'Hopper', 'Turing', 'Núñez', 'Liskov', '李')
  ),
  elt(1 + n % 8, 'FR', 'DE', 'US', 'GB', 'ES', 'IT', 'NL', 'SE'),
  n % 9 = 0,
  elt(
    1 + n % 4,
    '[]', '["newsletter"]', '["newsletter", "beta"]', '["needs, care", "said \\"hi\\""]'
  ),
  if(
    n % 3 > 0,
    concat(
      '{"theme": "', elt(1 + n % 2, 'light', 'dark'),
      '", "emails": {"weekly": ', if(n % 5 = 0, 'true', 'false'), '}}'
    ),
    NULL
  ),
  if(n % 6 > 0, '1950-01-01' + INTERVAL n * 9 DAY, NULL),
  '2025-01-01 08:00:00' + INTERVAL n * 4 HOUR,
  '2025-01-01 08:00:00' + INTERVAL n * 4 HOUR
FROM numbers
WHERE n <= 2000;

INSERT INTO products
  (id, sku, name, category, price, stock, handling_time, thumbnail, description)
SELECT
  n,
  concat('SKU-', lpad(n, 3, '0')),
  concat(elt(1 + n % 4, 'Mechanical keyboard', 'Headphones', 'USB-C cable', 'Desk lamp'), ' ', n),
  elt(1 + n % 4, 'input', 'audio', 'cables', 'desk'),
  9.99 + (n * 37) % 240,
  (n * 53) % 400,
  sec_to_time((n % 5) * 86400 + (n % 7) * 5400),
  -- A PNG signature, then arbitrary bytes.
  if(n % 3 > 0, concat(x'89504e470d0a1a0a', unhex(md5(concat('product ', n)))), NULL),
  CASE n % 4
    WHEN 0 THEN NULL
    WHEN 1 THEN ''
    ELSE concat('First line\nSecond line of product ', n)
  END
FROM numbers
WHERE n <= 40;

CREATE TEMPORARY TABLE lines_of_orders (
  order_id bigint NOT NULL,
  line_number int NOT NULL,
  product_id int NOT NULL,
  quantity int NOT NULL,
  unit_price decimal(10, 2) NOT NULL,
  PRIMARY KEY (order_id, line_number)
);
INSERT INTO lines_of_orders
SELECT o.n, l.n, p.id, 1 + (o.n * 3 + l.n) % 5, p.price
FROM numbers AS o
JOIN (SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4) AS l
  ON l.n <= 1 + o.n % 4
JOIN products AS p ON p.id = 1 + (o.n * 7 + l.n * 11) % 40
WHERE o.n <= 20000;

INSERT INTO orders
  (id, customer_id, status, total, currency, details, shipped_at, created_at, updated_at)
SELECT
  o.id,
  1 + (o.id * 17) % 2000,
  o.status,
  o.total,
  if(o.id % 4 = 0, 'USD', 'EUR'),
  concat(
    '{"gift": ', if(o.id % 25 = 0, 'true', 'false'),
    ', "coupon": ', if(o.id % 10 = 0, '"WELCOME"', 'null'),
    ', "channel": "', elt(1 + o.id % 3, 'web', 'store', 'phone'), '"}'
  ),
  if(o.status IN ('shipped', 'refunded'), o.created_at + INTERVAL 51 HOUR, NULL),
  o.created_at,
  o.created_at
FROM (
  SELECT
    order_id AS id,
    elt(
      1 + order_id % 8,
      'paid', 'shipped', 'paid', 'pending', 'shipped', 'refunded', 'paid', 'cancelled'
    ) AS status,
    sum(quantity * unit_price) AS total,
    '2026-01-01 00:00:00' + INTERVAL order_id * 26 MINUTE AS created_at
  FROM lines_of_orders
  GROUP BY order_id
) AS o
ORDER BY o.id;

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
  if(order_id % 20 > 0, 'Damaged', NULL),
  '2026-03-01 10:00:00' + INTERVAL order_id HOUR
FROM lines_of_orders
WHERE order_id <= 2000 AND order_id % 10 = 0 AND line_number = 1;

-- Rows n and n + 50 are identical.
INSERT INTO newsletter_signups (email, source, signed_up_at)
SELECT
  if(n % 50 > 0, concat('reader', n % 50, '@example.com'), NULL),
  elt(1 + n % 50 % 3, 'footer', 'popup', NULL),
  '2026-02-01 12:00:00' + INTERVAL n % 50 DAY
FROM (SELECT n - 1 AS n FROM numbers WHERE n <= 100) AS signups
ORDER BY n;

INSERT INTO `Odd Names` VALUES
  (1, 'first', 'a b', 'say "hi"', 'say `hi`', 'août'),
  (2, 'second', NULL, '', '', '; DROP TABLE x; --');

INSERT INTO type_samples VALUES
  (
    1, 'typical', 7, 42, 70000, 9000, 9000, 1.5, 2.25, 1234.56, true, b'101', 'abc', 'short', 'hello',
    x'deadbeef', x'cafe', x'deadbeef', '2026-02-28', '13:45:30.123456',
    '2026-02-28 13:45:30.123456', '2026-02-28 13:45:30.123456', 2026, 'paid', 'red,blue',
    '{"a": [true, null], "b": 1}', ST_GeomFromText('POINT(1.5 -2)')
  ),
  (
    2, 'null', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  ),
  (
    3, 'empty', 0, 0, 0, 0, 0, 0, 0, 0, false, 0, '', '', '', '', '', '', '1970-01-01', '00:00:00',
    '1970-01-01 00:00:00', '1970-01-01 00:00:01', 1970, 'pending', '', '{}',
    ST_GeomFromText('POINT(0 0)')
  ),
  (
    4, 'largest', 127, 32767, 8388607, 9223372036854775807, 18446744073709551615, 3.40282e38,
    1.7976931348623157e308, 99999999999999999999999999999.999999999, true, b'111111111111', 'xxxxx',
    repeat('x', 20), repeat('long text ', 1000), x'ffffffff', unhex(repeat('ff', 20)),
    unhex(repeat('00ff', 2048)), '9999-12-31', '838:59:59', '9999-12-31 23:59:59.999999',
    '2038-01-19 03:14:07.999999', 2155, 'cancelled', 'red,green,blue,with space',
    '{"n": 9007199254740993, "deep": {"deep": {"deep": [[[1]]]}}}',
    ST_GeomFromText('POINT(1e300 1e300)')
  ),
  (
    5, 'smallest', -128, -32768, -8388608, -9223372036854775808, 0, -3.40282e38,
    -1.7976931348623157e308, -99999999999999999999999999999.999999999, false, 0, ' a', '\\N',
    'tab\there\nnew line\r\n🎉 family 👩‍👩‍👧 日本語 é العربية', x'00', x'00', x'00', '1000-01-01',
    '-838:59:59', '1000-01-01 00:00:00', '1970-01-01 00:00:01', 1901, 'pending', 'red', '"text"',
    ST_GeomFromText('POINT(-1e300 -1e300)')
  );

-- Dates that do not exist, which older applications write in place of NULL. A server refuses them
-- unless it is told otherwise.
SET sql_mode = '';
INSERT INTO type_samples (id, label, a_date, a_time, a_datetime, a_timestamp, a_year) VALUES
  (6, 'zero dates', '0000-00-00', '00:00:00', '0000-00-00 00:00:00', '0000-00-00 00:00:00', 0),
  (7, 'partial dates', '2026-00-00', NULL, '2026-02-00 00:00:00', NULL, NULL);
SET sql_mode = DEFAULT;

INSERT INTO `audit`.events (id, happened_at, actor, action, entity_id, payload)
SELECT
  n,
  '2026-01-01 00:00:00' + INTERVAL n * 31 SECOND,
  if(n % 11 > 0, concat('user', n % 500), NULL),
  elt(1 + n % 5, 'order.created', 'order.paid', 'order.shipped', 'customer.login', 'product.viewed'),
  1 + (n * 7919) % 20000,
  if(n % 10 = 0, concat('{"attempt": ', n % 3, '}'), NULL)
FROM numbers
ORDER BY n;

DROP TEMPORARY TABLE numbers, lines_of_orders;
