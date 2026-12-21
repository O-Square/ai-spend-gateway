-- The ledger is append-only. Rows are written once and never changed:
-- prices are recomputed from the token counts, never by editing a row.
-- A trigger enforces it for every role, the gateway's included.
CREATE FUNCTION usage_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'usage_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER usage_events_no_update_or_delete
  BEFORE UPDATE OR DELETE ON usage_events
  FOR EACH ROW EXECUTE FUNCTION usage_events_append_only();
--> statement-breakpoint
CREATE TRIGGER usage_events_no_truncate
  BEFORE TRUNCATE ON usage_events
  FOR EACH STATEMENT EXECUTE FUNCTION usage_events_append_only();
--> statement-breakpoint
-- Token counts and latency can't be negative, and the status is one we know.
ALTER TABLE usage_events
  ADD CONSTRAINT usage_events_tokens_not_negative CHECK (
    input_tokens >= 0 AND cached_input_tokens >= 0 AND cache_write_tokens >= 0
    AND output_tokens >= 0 AND latency_ms >= 0
  ),
  ADD CONSTRAINT usage_events_status_known CHECK (
    status IN ('ok', 'error', 'rejected', 'client_closed', 'stream_cut')
  );
