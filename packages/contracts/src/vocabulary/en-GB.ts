import type { VocabularyEntry, VocabularyKey } from './keys.ts';

/** Delta over `en`: only the keys whose word differs in Great Britain. */
export const EN_GB_VOCABULARY: Partial<Record<VocabularyKey, VocabularyEntry>> = {
  'subtype.unit.apartment': { label: 'flat', plural: 'flats' },
  'subtype.house.townhouse': { label: 'terraced house' },
  'spec.elevator': { label: 'lift' },
  'spec.condition.renovated': { label: 'refurbished' },
  'operation.rental': { label: 'let' },
};
