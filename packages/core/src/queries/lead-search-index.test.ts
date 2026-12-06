import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTestDb } from '../testing.ts';

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows?: T[] }).rows ?? [];
}

describe('lead search indexes', () => {
  it('creates pg_trgm GIN indexes for lead name and contact value', async () => {
    const db = await createTestDb();

    const extensions = rows<{ extname: string }>(await db.execute(sql`
      select extname from pg_extension where extname = 'pg_trgm'
    `));
    expect(extensions).toEqual([{ extname: 'pg_trgm' }]);

    const indexes = rows<{ tablename: string; columnname: string; amname: string; opcname: string }>(await db.execute(sql`
      select
        tbl.relname as tablename,
        att.attname as columnname,
        am.amname as amname,
        op.opcname as opcname
      from pg_index idx
      join pg_class tbl on tbl.oid = idx.indrelid
      join pg_class ind on ind.oid = idx.indexrelid
      join pg_am am on am.oid = ind.relam
      join pg_attribute att on att.attrelid = tbl.oid and att.attnum = idx.indkey[0]
      join pg_opclass op on op.oid = idx.indclass[0]
      where am.amname = 'gin' and op.opcname = 'gin_trgm_ops'
    `));

    expect(indexes).toEqual(expect.arrayContaining([
      { tablename: 'leads', columnname: 'name', amname: 'gin', opcname: 'gin_trgm_ops' },
      { tablename: 'lead_contacts', columnname: 'value', amname: 'gin', opcname: 'gin_trgm_ops' },
    ]));
  });
});
