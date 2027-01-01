-- The shop of seed/02-schema.sql, as far as the types of SQLite go: it only has integers, reals, texts
-- and bytes, and keeps the names of other types as they are written.
--
-- A file has one schema, `main`, so `events` is beside the other tables.
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  external_id uuid NOT NULL UNIQUE,
  email text NOT NULL UNIQUE CHECK (email LIKE '%_@_%'),
  name text NOT NULL,
  country char(2) NOT NULL,
  vip boolean NOT NULL DEFAULT false,
  tags json NOT NULL DEFAULT '[]',
  preferences json,
  birth_date date,
  created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Its key never takes the number of a deleted row again: the last one is in `sqlite_sequence`.
CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('input', 'audio', 'cables', 'desk')),
  price decimal(10, 2) NOT NULL CHECK (price >= 0),
  price_with_tax decimal(10, 2) GENERATED ALWAYS AS (round(price * 1.20, 2)) STORED,
  stock integer NOT NULL DEFAULT 0,
  handling_time text NOT NULL DEFAULT '24:00:00',
  thumbnail blob,
  description text
);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers (id),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'shipped', 'refunded', 'cancelled')),
  total decimal(10, 2) NOT NULL,
  currency char(3) NOT NULL DEFAULT 'EUR',
  details json NOT NULL DEFAULT '{}',
  shipped_at timestamp,
  created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES products (id),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price decimal(10, 2) NOT NULL,
  line_total decimal(12, 2) GENERATED ALWAYS AS (round(quantity * unit_price, 2)) STORED
);

-- A variant of order_items with a composite primary key.
CREATE TABLE order_lines (
  order_id integer NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  line_number integer NOT NULL,
  product_id integer NOT NULL REFERENCES products (id),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price decimal(10, 2) NOT NULL,
  PRIMARY KEY (order_id, line_number)
) WITHOUT ROWID;

-- Has a composite foreign key.
CREATE TABLE order_line_returns (
  id INTEGER PRIMARY KEY,
  order_id integer NOT NULL,
  line_number integer NOT NULL,
  reason text,
  returned_at timestamp NOT NULL,
  CONSTRAINT order_line_returns_line_fkey
    FOREIGN KEY (order_id, line_number) REFERENCES order_lines (order_id, line_number)
);

-- No primary key, and some rows are identical.
CREATE TABLE newsletter_signups (
  email text,
  source text,
  signed_up_at timestamp
);

-- Every identifier needs quoting.
CREATE TABLE "Odd Names" (
  "Id" INTEGER PRIMARY KEY,
  "order" text,
  "with space" text,
  "with ""quotes""" text,
  "été" text
);

-- Typical, null, empty and extreme values of each class. Only the last table of the file refuses a
-- value of another class: everywhere else, a column can hold any of them.
CREATE TABLE type_samples (
  id INTEGER PRIMARY KEY,
  label text NOT NULL,
  an_integer integer,
  a_real real,
  a_numeric numeric,
  a_boolean boolean,
  a_text text,
  a_varchar varchar(20),
  a_blob blob,
  a_date date,
  a_timestamp timestamp,
  a_json json,
  an_any
);

CREATE TABLE strict_samples (
  id INTEGER PRIMARY KEY,
  an_int INT,
  a_real REAL,
  a_text TEXT,
  a_blob BLOB,
  an_any ANY
) STRICT;

CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  happened_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor text,
  action text NOT NULL,
  entity_id integer NOT NULL,
  payload json
);
