import { zoneUpsert } from '@temari/contracts';
import { upsertZone } from '../inventory/zone.ts';
import type { Handler } from '../pipeline.ts';

export const zoneUpsertHandler: Handler = async (tx, input, ctx) => {
  const parsed = zoneUpsert.input.parse(input);
  return upsertZone(tx, parsed, ctx);
};
