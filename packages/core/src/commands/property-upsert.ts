import { propertyUpsert } from '@temari/contracts';
import { loadNeutralProperty } from '../inventory/property.ts';
import type { Handler } from '../pipeline.ts';

export const propertyUpsertHandler: Handler = async (tx, input, ctx) => {
  const parsed = propertyUpsert.input.parse(input);
  return loadNeutralProperty(tx, parsed, ctx);
};
