CREATE TABLE "conversation_memories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_memories_text_check" CHECK (length("conversation_memories"."text") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "conversations" DROP CONSTRAINT "conversations_account_channel_address_connection_key";--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_conversation_provider_message_id_key";--> statement-breakpoint
ALTER TABLE "account_secrets" DROP CONSTRAINT "account_secrets_provider_check";--> statement-breakpoint
ALTER TABLE "conversations" DROP CONSTRAINT "conversations_channel_check";--> statement-breakpoint
ALTER TABLE "model_calls" DROP CONSTRAINT "model_calls_provider_check";--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "lead_address" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "meta" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "transport_message_id" text;--> statement-breakpoint
ALTER TABLE "conversation_memories" ADD CONSTRAINT "conversation_memories_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_memories" ADD CONSTRAINT "conversation_memories_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_memories_account_conversation_idx" ON "conversation_memories" USING btree ("account_id","conversation_id");--> statement-breakpoint
ALTER TABLE "messages" DROP COLUMN "provider_message_id";--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_account_lead_key" UNIQUE("account_id","lead_id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_transport_message_id_key" UNIQUE("conversation_id","transport_message_id");--> statement-breakpoint
ALTER TABLE "account_secrets" ADD CONSTRAINT "account_secrets_provider_check" CHECK ("account_secrets"."provider" in ('openai', 'anthropic', 'openai_compatible'));--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_channel_check" CHECK ("conversations"."channel" in ('internal', 'whatsapp', 'sms', 'email'));--> statement-breakpoint
ALTER TABLE "model_calls" ADD CONSTRAINT "model_calls_provider_check" CHECK ("model_calls"."provider" in ('openai', 'anthropic', 'openai_compatible'));--> statement-breakpoint
-- hand-written tail (drizzle never emits RLS): the baseline owns the rest.
ALTER TABLE "conversation_memories" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "conversation_memories" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "conversation_memories" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);
