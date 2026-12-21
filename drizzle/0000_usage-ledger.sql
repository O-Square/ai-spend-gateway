CREATE TABLE "usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"team" text NOT NULL,
	"feature" text NOT NULL,
	"customer" text,
	"requested_model" text NOT NULL,
	"provider" text,
	"model" text,
	"status" text NOT NULL,
	"http_status" integer NOT NULL,
	"error_code" text,
	"streamed" boolean NOT NULL,
	"latency_ms" integer NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"cached_input_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"tokens_estimated" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "usage_events_tenant_time" ON "usage_events" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "usage_events_tenant_team_time" ON "usage_events" USING btree ("tenant_id","team","created_at");