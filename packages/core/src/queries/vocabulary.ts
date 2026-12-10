import { vocabularyGet } from '@temari/contracts';
import type { QueryHandler } from './pipeline.ts';
import { loadVocabulary } from '../vocabulary/index.ts';

export const vocabularyGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = vocabularyGet.input.parse(input);
  return loadVocabulary(tx, ctx.accountId, parsed.locale);
};
