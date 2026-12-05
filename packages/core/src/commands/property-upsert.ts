import { propertyUpsert } from '@temari/contracts';
import {
  createProperty, findExternalRefPropertyId, upsertProperty,
} from '../inventory/property.ts';
import type { Handler } from '../pipeline.ts';

export const propertyUpsertHandler: Handler = async (tx, input, ctx) => {
  const parsed = propertyUpsert.input.parse(input);
  const accountId = ctx.accountId!;
  const known = parsed.property_id ?? (parsed.external
    ? await findExternalRefPropertyId(
      tx, accountId, parsed.external.source, parsed.external.external_id,
    )
    : null);
  return known
    ? upsertProperty(tx, parsed, ctx)
    : createProperty(tx, parsed, ctx);
};
