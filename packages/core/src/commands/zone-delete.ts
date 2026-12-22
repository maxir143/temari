import { zoneDelete } from '@temari/contracts';
import { deleteZone } from '../inventory/zone.ts';
import type { Handler } from '../pipeline.ts';

export const zoneDeleteHandler: Handler = async (tx, input, ctx) => {
  const parsed = zoneDelete.input.parse(input);
  return deleteZone(tx, parsed, ctx);
};
