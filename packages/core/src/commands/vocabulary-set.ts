import { vocabularySet } from '@temari/contracts';
import type { Handler } from '../pipeline.ts';
import { setVocabularyOverride } from '../vocabulary/index.ts';

export const vocabularySetHandler: Handler = async (tx, input, ctx) => {
  const parsed = vocabularySet.input.parse(input);
  return { output: await setVocabularyOverride(tx, ctx.accountId!, parsed), events: [] };
};
