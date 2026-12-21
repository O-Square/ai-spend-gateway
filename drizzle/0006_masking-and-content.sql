CREATE TABLE "call_contents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"messages" jsonb NOT NULL,
	"answer" text
);
--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "masked_entities" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "call_contents_tenant_time" ON "call_contents" USING btree ("tenant_id","created_at");