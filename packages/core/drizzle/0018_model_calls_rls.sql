ALTER TABLE "model_calls" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "model_calls" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "model_calls" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);
