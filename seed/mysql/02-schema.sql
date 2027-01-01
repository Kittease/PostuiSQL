-- The shop of seed/02-schema.sql, as far as the types of MySQL and MariaDB go. Both run this file.
--
-- A schema is a database here. `audit` stands for the second database of each copy, which is named
-- after the first one: see scripts/mysql.ts.
CREATE TABLE customers (
  id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  external_id char(36) NOT NULL UNIQUE COMMENT 'Identifier shared with other systems',
  email varchar(255) NOT NULL UNIQUE CHECK (email LIKE '%_@_%'),
  name varchar(100) NOT NULL,
  country char(2) NOT NULL,
  vip boolean NOT NULL DEFAULT false,
  tags json NOT NULL DEFAULT (json_array()),
  preferences json,
  birth_date date,
  created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) COMMENT 'People who placed at least one order';

CREATE TABLE products (
  id int NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sku varchar(20) NOT NULL UNIQUE,
  name varchar(100) NOT NULL,
  category enum('input', 'audio', 'cables', 'desk') NOT NULL,
  price decimal(10, 2) NOT NULL CHECK (price >= 0),
  price_with_tax decimal(10, 2) GENERATED ALWAYS AS (round(price * 1.20, 2)) STORED,
  stock int NOT NULL DEFAULT 0,
  handling_time time NOT NULL DEFAULT '24:00:00',
  thumbnail blob,
  description text
);

CREATE TABLE orders (
  id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id bigint NOT NULL,
  status enum('pending', 'paid', 'shipped', 'refunded', 'cancelled') NOT NULL DEFAULT 'pending',
  total decimal(10, 2) NOT NULL,
  currency char(3) NOT NULL DEFAULT 'EUR',
  details json NOT NULL DEFAULT (json_object()),
  shipped_at timestamp NULL,
  created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY orders_customer_id_idx (customer_id),
  KEY orders_created_at_idx (created_at DESC),
  CONSTRAINT orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customers (id)
);

CREATE TABLE order_items (
  id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id bigint NOT NULL,
  product_id int NOT NULL,
  quantity int NOT NULL CHECK (quantity > 0),
  unit_price decimal(10, 2) NOT NULL,
  line_total decimal(12, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
  KEY order_items_order_id_idx (order_id),
  CONSTRAINT order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES orders (id)
    ON DELETE CASCADE,
  CONSTRAINT order_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES products (id)
);

CREATE TABLE order_lines (
  order_id bigint NOT NULL,
  line_number int NOT NULL,
  product_id int NOT NULL,
  quantity int NOT NULL CHECK (quantity > 0),
  unit_price decimal(10, 2) NOT NULL,
  PRIMARY KEY (order_id, line_number),
  CONSTRAINT order_lines_order_id_fkey FOREIGN KEY (order_id) REFERENCES orders (id)
    ON DELETE CASCADE,
  CONSTRAINT order_lines_product_id_fkey FOREIGN KEY (product_id) REFERENCES products (id)
) COMMENT 'Variant of order_items with a composite primary key';

CREATE TABLE order_line_returns (
  id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id bigint NOT NULL,
  line_number int NOT NULL,
  reason text,
  returned_at timestamp NOT NULL,
  CONSTRAINT order_line_returns_order_id_line_number_fkey FOREIGN KEY (order_id, line_number)
    REFERENCES order_lines (order_id, line_number)
) COMMENT 'Has a composite foreign key';

CREATE TABLE newsletter_signups (
  email varchar(255),
  source varchar(20),
  signed_up_at timestamp NULL
) COMMENT 'No primary key, and some rows are identical';

CREATE TABLE `Odd Names` (
  `Id` int NOT NULL PRIMARY KEY,
  `order` text,
  `with space` text,
  `with "quotes"` text,
  `with ``backquotes``` text,
  `été` text
) COMMENT 'Every identifier needs quoting';

CREATE TABLE type_samples (
  id int NOT NULL PRIMARY KEY,
  label varchar(20) NOT NULL,
  a_tinyint tinyint,
  a_smallint smallint,
  a_mediumint mediumint,
  a_bigint bigint,
  an_unsigned_bigint bigint unsigned,
  a_float float,
  a_double double,
  a_decimal decimal(38, 9),
  a_boolean boolean,
  some_bits bit(12),
  a_char char(5),
  a_varchar varchar(20),
  a_text text,
  a_binary binary(4),
  a_varbinary varbinary(20),
  a_blob blob,
  a_date date,
  a_time time(6),
  a_datetime datetime(6),
  a_timestamp timestamp(6) NULL,
  a_year year,
  an_enum enum('pending', 'paid', 'shipped', 'refunded', 'cancelled'),
  a_set set('red', 'green', 'blue', 'with space'),
  a_json json,
  a_point point
) COMMENT 'Typical, null, empty and extreme values of each type';

CREATE TABLE `audit`.events (
  id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  happened_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor varchar(100),
  action varchar(50) NOT NULL,
  entity_id bigint NOT NULL,
  payload json
);
