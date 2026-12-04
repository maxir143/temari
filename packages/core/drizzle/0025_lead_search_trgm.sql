CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS leads_name_trgm_idx ON leads USING gin (name gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS lead_contacts_value_trgm_idx ON lead_contacts USING gin (value gin_trgm_ops);
