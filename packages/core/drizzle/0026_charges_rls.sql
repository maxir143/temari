-- Custom SQL migration file, put your code below! --
-- property_charges is a tenant row: it gets the same RLS backstop as every sibling
-- table (docs/architecture.md; pattern from 0002_app_role_rls.sql).
ALTER TABLE "property_charges" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "property_charges" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "property_charges" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);
