-- Accounts belong to the server, not to one database: this file may run many times.
CREATE USER IF NOT EXISTS postuisql IDENTIFIED BY 'postuisql';
GRANT ALL PRIVILEGES ON *.* TO postuisql WITH GRANT OPTION;

CREATE USER IF NOT EXISTS readonly IDENTIFIED BY 'readonly';
GRANT SELECT, SHOW VIEW ON *.* TO readonly;
