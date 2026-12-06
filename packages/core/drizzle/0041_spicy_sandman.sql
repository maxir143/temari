CREATE TABLE "outbox_lanes" (
	"account_id" uuid NOT NULL,
	"lane" text NOT NULL,
	"state" text DEFAULT 'closed' NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"opened_at" timestamp with time zone,
	"probe_at" timestamp with time zone,
	"cooldown_seconds" integer DEFAULT 900 NOT NULL,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_lanes_account_id_lane_pk" PRIMARY KEY("account_id","lane"),
	CONSTRAINT "outbox_lanes_state_check" CHECK ("outbox_lanes"."state" in ('closed', 'open', 'half_open'))
);
--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "lane" text;--> statement-breakpoint
ALTER TABLE "outbox_lanes" ADD CONSTRAINT "outbox_lanes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_lane_idx" ON "outbox" USING btree ("account_id","lane") WHERE "outbox"."lane" is not null;