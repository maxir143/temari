-- Custom SQL migration file, put your code below! --
-- Floor and tower fold into the address text before 0019 drops their columns
-- (docs: tower, floor and interior are part of the address). Rows without an own
-- address keep address = null so they still inherit the parent's location; their
-- floor/tower values are dropped (accepted pre-launch loss, docs/heuristics.md).
UPDATE "properties" SET "address" = concat_ws(', ',
  coalesce("address_private", "address_public"),
  CASE WHEN "tower" IS NOT NULL THEN 'Torre ' || "tower" END,
  CASE WHEN "floor" IS NOT NULL THEN 'Piso ' || "floor"::text END)
WHERE "address_private" IS NOT NULL OR "address_public" IS NOT NULL;--> statement-breakpoint
-- A row that never had an address defaults to private, matching the create default,
-- so a first address entered later is not published through a stale public flag.
UPDATE "properties" SET "address_is_private" = CASE
  WHEN "address_private" IS NOT NULL THEN NOT "reveal_private_address"
  WHEN "address_public" IS NOT NULL THEN FALSE
  ELSE TRUE
END;
