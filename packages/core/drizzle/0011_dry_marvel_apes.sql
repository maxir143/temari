-- 0010 labeled every pre-existing message `internal`; the session knows its channel.
-- Only real transport traffic is relabeled: a message with no thread id never left.
UPDATE "messages" m
SET "channel" = c."channel"
FROM "conversations" c
WHERE c."id" = m."conversation_id"
  AND c."account_id" = m."account_id"
  AND m."channel" = 'internal'
  AND m."transport_message_id" IS NOT NULL
  AND c."channel" <> 'internal';--> statement-breakpoint
-- Migrations run as the owner, which bypasses FORCE ROW LEVEL SECURITY: this scan sees every tenant.
ALTER TABLE "messages" DROP CONSTRAINT "messages_conversation_transport_message_id_key";--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_transport_message_id_key" UNIQUE("conversation_id","channel","transport_message_id");
