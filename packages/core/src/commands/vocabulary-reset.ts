import { vocabularyReset } from '@temari/contracts';
import type { Handler } from '../pipeline.ts';
import { resetVocabularyOverride } from '../vocabulary/index.ts';

export const vocabularyResetHandler: Handler = async (tx, input, ctx) => {
  const parsed = vocabularyReset.input.parse(input);
  return { output: await resetVocabularyOverride(tx, ctx.accountId!, parsed), events: [] };
};
