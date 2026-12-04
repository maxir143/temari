import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTestDb } from '../testing.ts';

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows?: T[] }).rows ?? [];
}

describe('lead search indexes', () => {
  it('creates pg_trgm and GIN indexes for lead name and contact value', async () => {
    const db = await createTestDb();

    const extensions = rows<{ extname: string }>(await db.execute(sql`
      select extname from pg_extension where extname = 'pg_trgm'
    `));
    expect(extensions).toEqual([{ extname: 'pg_trgm' }]);

    const indexes = rows<{ indexname: string; tablename: string; indexdef: string }>(await db.execute(sql`
      select indexname, tablename, indexdef from pg_indexes
      where indexname in ('leads_name_trgm_idx', 'lead_contacts_value_trgm_idx')
      order by indexname
    `));
    expect(indexes.map((index) => index.indexname)).toEqual([
      'lead_contacts_value_trgm_idx',
      'leads_name_trgm_idx',
    ]);
    expect(indexes).toEqual([
      expect.objectContaining({ tablename: 'lead_contacts' }),
      expect.objectContaining({ tablename: 'leads' }),
    ]);
    for (const index of indexes) {
      expect(index.indexdef).toContain('USING gin');
      expect(index.indexdef).toContain('gin_trgm_ops');
    }
  });
});
