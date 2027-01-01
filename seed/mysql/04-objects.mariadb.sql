-- What only MariaDB has. MySQL does not run this file.
CREATE SEQUENCE invoice_numbers START WITH 1000;

CREATE TABLE mariadb_samples (
  id int NOT NULL PRIMARY KEY,
  a_uuid uuid,
  an_inet4 inet4,
  an_inet6 inet6
) COMMENT 'Types that MySQL does not have';
INSERT INTO mariadb_samples VALUES
  (1, 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', '192.168.0.1', '2001:db8::1'),
  (2, NULL, NULL, NULL),
  (3, '00000000-0000-0000-0000-000000000000', '0.0.0.0', '::'),
  (4, 'ffffffff-ffff-ffff-ffff-ffffffffffff', '255.255.255.255', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff');
