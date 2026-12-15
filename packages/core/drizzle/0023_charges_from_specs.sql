INSERT INTO "property_charges" (id, account_id, property_id, kind, amount, currency, period, operation_type, created_at, updated_at)
SELECT gen_random_uuid(), account_id, property_id, key, value_number, substr(unit, 1, 3),
       CASE WHEN unit LIKE '%/year' THEN 'year' ELSE 'month' END, NULL, created_at, updated_at
FROM "property_specs" WHERE key IN ('maintenance_fee', 'property_tax') AND scope = 'unit' AND value_number IS NOT NULL;
--> statement-breakpoint
DELETE FROM "property_specs" WHERE key IN ('maintenance_fee', 'property_tax');
