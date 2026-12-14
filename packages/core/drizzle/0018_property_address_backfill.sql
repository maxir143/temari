-- Custom SQL migration file, put your code below! --
UPDATE "properties" SET "address" = coalesce("address_private", "address_public"),
  "address_is_private" = ("address_private" is not null and not "reveal_private_address");
