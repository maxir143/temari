import { propertyMerge } from '@temari/contracts';
import { mergeProperties } from '../inventory/property.ts';
import type { Handler } from '../pipeline.ts';

export const propertyMergeHandler: Handler = async (tx, input, ctx) => {
  return mergeProperties(tx, propertyMerge.input.parse(input), ctx);
};
