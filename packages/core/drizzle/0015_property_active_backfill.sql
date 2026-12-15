-- Custom SQL migration file, put your code below! --
UPDATE "properties" SET "active" = ("status" = 'available');