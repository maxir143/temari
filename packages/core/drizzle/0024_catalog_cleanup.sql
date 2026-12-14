-- Custom SQL migration file, put your code below! --
DELETE FROM "property_specs" WHERE "key" IN ('usage_weeks_per_year', 'usage_schedule');--> statement-breakpoint
DELETE FROM "property_specs" s WHERE s."key" = 'service_room'
  AND EXISTS (SELECT 1 FROM "property_specs" c WHERE c.property_id = s.property_id AND c.scope = s.scope AND c.key = 'service_rooms');--> statement-breakpoint
UPDATE "property_specs" SET "key" = 'service_rooms', value_number = 1, value_boolean = NULL
  WHERE "key" = 'service_room' AND value_boolean = true;--> statement-breakpoint
DELETE FROM "property_specs" WHERE "key" = 'service_room';--> statement-breakpoint
UPDATE "property_specs" SET "key" = 'exposure' WHERE "key" = 'orientation';--> statement-breakpoint
UPDATE "properties" SET "subtype" = NULL WHERE "kind" = 'development';--> statement-breakpoint
UPDATE "properties" SET "subtype" = 'office_building' WHERE "kind" = 'building' AND "subtype" = 'office';--> statement-breakpoint
UPDATE "properties" SET "subtype" = NULL WHERE "kind" = 'building' AND "subtype" IN ('residential', 'mixed');--> statement-breakpoint
UPDATE "properties" SET "subtype" = NULL WHERE "kind" = 'terrain' AND "subtype" = 'agricultural';--> statement-breakpoint
UPDATE "properties" SET "subtype" = NULL WHERE "kind" = 'unit' AND "subtype" = 'fraction';
