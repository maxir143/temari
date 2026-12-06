-- Expand/contract: old mapped records are loaded records from the previous ETL step.
UPDATE inbound_records SET status = 'loaded' WHERE status = 'mapped';
