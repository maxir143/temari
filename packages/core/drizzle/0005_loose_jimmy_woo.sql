ALTER TABLE "csv_files" ADD COLUMN "mapping" jsonb;--> statement-breakpoint
ALTER TABLE "csv_files" ADD COLUMN "test_state" text DEFAULT 'untested' NOT NULL;--> statement-breakpoint
ALTER TABLE "csv_files" ADD COLUMN "test_summary" jsonb;--> statement-breakpoint
ALTER TABLE "csv_files" ADD COLUMN "test_run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "csv_files" ADD CONSTRAINT "csv_files_test_state_check" CHECK ("csv_files"."test_state" in ('untested', 'passed', 'failed'));