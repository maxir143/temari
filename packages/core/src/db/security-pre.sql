-- Applied before every migrate: what the migration itself references. Idempotent.
-- The role is what pgPolicy in schema.ts points at; pg_trgm backs the gin_trgm_ops indexes.

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'temari_app') THEN
    CREATE ROLE temari_app NOLOGIN;
  END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS pg_trgm;
