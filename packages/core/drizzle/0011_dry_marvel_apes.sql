ALTER TABLE "messages" DROP CONSTRAINT "messages_conversation_transport_message_id_key";--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_transport_message_id_key" UNIQUE("conversation_id","channel","transport_message_id");
