-- What only MySQL has. MariaDB does not run this file.
CREATE INDEX customers_lower_name_idx ON customers ((lower(name)));
