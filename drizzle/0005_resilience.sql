ALTER TABLE "usage_events" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "fallback" boolean DEFAULT false NOT NULL;