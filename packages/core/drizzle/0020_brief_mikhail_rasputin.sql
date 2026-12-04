ALTER TABLE "model_calls" DROP CONSTRAINT "model_calls_outcome_check";--> statement-breakpoint
CREATE INDEX "activities_account_user_starts_at_idx" ON "activities" USING btree ("account_id","user_id","starts_at");--> statement-breakpoint
ALTER TABLE "model_calls" ADD CONSTRAINT "model_calls_outcome_check" CHECK ("model_calls"."outcome" in ('ok', 'error'));