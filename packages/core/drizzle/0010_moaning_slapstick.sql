ALTER TABLE "connections" DROP CONSTRAINT "connections_source_check";--> statement-breakpoint
ALTER TABLE "inbound_records" DROP CONSTRAINT "inbound_records_source_check";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "channel" text DEFAULT 'internal' NOT NULL;--> statement-breakpoint
CREATE INDEX "messages_conversation_created_idx" ON "messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_body_trgm_idx" ON "messages" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_source_check" CHECK ("connections"."source" in ('csv', 'api', 'whatsapp', 'sms', 'email'));--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_source_check" CHECK ("inbound_records"."source" in ('csv', 'api', 'whatsapp', 'sms', 'email'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_check" CHECK ("messages"."channel" in ('internal', 'whatsapp', 'sms', 'email'));