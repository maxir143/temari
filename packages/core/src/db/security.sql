-- Applied after every migrate (migrate-cli.ts and the test db helper). Idempotent.
-- Holds what drizzle cannot express; RLS policies themselves live in schema.ts (pgPolicy).
-- Run security-pre.sql first. A squash of drizzle/ must never drop this file's effects:
-- tenant isolation depends on it.

GRANT USAGE ON SCHEMA public TO temari_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO temari_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO temari_app;

-- FORCE applies RLS to the table owner too. Every table with a policy gets it, so a new
-- tenant table cannot be forgotten.
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT DISTINCT tablename FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- One notification per outbox insert statement, delivered on commit. The worker LISTENs
-- to wake its drain loops instead of waiting for the next POLL_MS tick.
CREATE OR REPLACE FUNCTION temari_notify_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('temari_outbox', '');
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS outbox_notify ON outbox;
CREATE TRIGGER outbox_notify AFTER INSERT ON outbox
  FOR EACH STATEMENT EXECUTE FUNCTION temari_notify_outbox();
