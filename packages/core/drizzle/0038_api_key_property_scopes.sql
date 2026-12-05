-- Keys hold a scope snapshot from when they were issued. Owner/admin role scopes now
-- include properties:*, so bring their existing active keys up to the same snapshot.
UPDATE api_keys k
SET scopes = k.scopes
  || CASE
      WHEN NOT k.scopes @> ARRAY['properties:write']::text[]
      THEN ARRAY['properties:write']::text[] ELSE ARRAY[]::text[] END
  || CASE
      WHEN NOT k.scopes @> ARRAY['properties:read']::text[]
      THEN ARRAY['properties:read']::text[] ELSE ARRAY[]::text[] END
FROM memberships m
WHERE m.account_id = k.account_id
  AND m.user_id = k.created_by_user_id
  AND m.role IN ('owner', 'admin')
  AND k.revoked_at IS NULL
  AND (k.expires_at IS NULL OR k.expires_at > now())
  AND (
    NOT k.scopes @> ARRAY['properties:write']::text[]
    OR NOT k.scopes @> ARRAY['properties:read']::text[]
  );
