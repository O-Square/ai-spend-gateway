CREATE TABLE "budget_counters" (
	"tenant_id" text NOT NULL,
	"scope" text NOT NULL,
	"period" text NOT NULL,
	"spent_nanos" bigint DEFAULT 0 NOT NULL,
	"reserved_nanos" bigint DEFAULT 0 NOT NULL,
	"alerted_at" timestamp with time zone,
	"capped_at" timestamp with time zone,
	CONSTRAINT "budget_counters_tenant_id_scope_period_pk" PRIMARY KEY("tenant_id","scope","period")
);
--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "downgraded" boolean DEFAULT false NOT NULL;