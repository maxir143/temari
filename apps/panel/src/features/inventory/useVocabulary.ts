import { useQuery } from '@tanstack/react-query';
import { localeForCountry, type Locale } from '@temari/contracts';
import { query } from '../../lib/api';
import { inventoryKeys } from './keys';

/**
 * El vocabulario de la cuenta: account.me → localeForCountry → vocabulary.get.
 * `label(key)` cae a la clave cuando el vocabulario no la trae.
 */
export function useVocabulary() {
  const me = useQuery({
    queryKey: inventoryKeys.account,
    queryFn: () => query('account.me', {}),
  });
  const locale: Locale | null = me.data ? localeForCountry(me.data.account.country) : null;
  const vocabulary = useQuery({
    queryKey: inventoryKeys.vocabulary(locale ?? ''),
    enabled: locale !== null,
    queryFn: () => query('vocabulary.get', { locale: locale! }),
  });

  const labels = new Map((vocabulary.data?.entries ?? []).map((e) => [e.key, e.label]));
  const label = (key: string): string => labels.get(key) ?? key;

  return {
    locale,
    label,
    isPending: me.isPending || vocabulary.isPending,
    isError: me.isError || vocabulary.isError,
  };
}
