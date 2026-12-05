INSERT INTO "account_secrets" (
  "id", "account_id", "provider", "label", "key_ciphertext", "last4", "version",
  "metadata", "created_by", "created_at", "rotated_at"
)
SELECT
  gen_random_uuid(), "account_id", 'openai', 'assistant', "key_ciphertext", "last4", "version",
  '{}'::jsonb, "created_by", "created_at", "rotated_at"
FROM "assistant_keys";
