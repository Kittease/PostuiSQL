-- Roles belong to the server, not to one database: this file may run many times.
DO $$
BEGIN
  CREATE ROLE readonly LOGIN PASSWORD 'readonly';
EXCEPTION
  WHEN duplicate_object OR unique_violation THEN NULL;
END
$$;

GRANT pg_read_all_data TO readonly;
