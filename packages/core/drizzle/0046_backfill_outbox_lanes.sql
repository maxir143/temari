-- Rows written before lanes existed have lane IS NULL and would bypass the breaker.
-- Rows the old build writes during cutover are covered only if this runs after it stops writing (deploy start).
UPDATE outbox SET lane = CASE type
  WHEN 'temari.message.outbound_requested.v1' THEN 'send:' || (envelope->'data'->>'connection_id')
  WHEN 'temari.webhook.delivery_requested.v1' THEN 'webhook:' || (envelope->'data'->>'subscription_id')
  ELSE 'ingest:' || (envelope->'data'->>'connection_id')
END
WHERE lane IS NULL
  AND status IN ('queued', 'processing')
  AND type IN (
    'temari.message.outbound_requested.v1',
    'temari.webhook.delivery_requested.v1',
    'temari.inbound.received.v1',
    'temari.inbound.transformed.v1'
  )
  AND envelope->'data'->>(CASE type WHEN 'temari.webhook.delivery_requested.v1' THEN 'subscription_id' ELSE 'connection_id' END) IS NOT NULL;
