-- The SECRET_OUTPUT_COMMANDS set in packages/core/src/pipeline.ts:
-- apikey.issue, auth.otp_verify, connection.create, webhook.create.
-- result is NOT NULL, so scrub to JSON null, the sentinel pipeline.ts stores for these commands.
UPDATE idempotency_keys SET result = 'null'::jsonb
  WHERE command IN ('apikey.issue', 'auth.otp_verify', 'webhook.create', 'connection.create');
