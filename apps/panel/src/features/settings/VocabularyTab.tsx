import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { localeForCountry, type VocabularyLocale } from '@temari/contracts';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { command, query } from '../../lib/api';
import { friendlyError, settingsKeys } from './keys';

type Entry = {
  key: string;
  label: string;
  plural: string | null;
  aliases: string[];
  overridden: boolean;
};

const localeLabels: Record<VocabularyLocale, string> = {
  en: 'Inglés',
  'en-GB': 'Inglés (Reino Unido)',
  'es-MX': 'Español (México)',
  'es-ES': 'Español (España)',
};

/** Search ignores case and accents so "recamaras" finds "Recámaras". */
function normalize(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

/** spec.<enum> and subtype keys group by their two-part prefix; everything else by the first part. */
function domainOf(key: string): string {
  const parts = key.split('.');
  const first = parts[0] ?? '';
  if ((first === 'subtype' || first === 'spec') && parts.length >= 3) {
    return `${first}.${parts[1] ?? ''}`;
  }
  return first;
}

function parseAliases(raw: string): string[] {
  return Array.from(new Set(
    raw.split(',').map((alias) => alias.trim()).filter((alias) => alias.length > 0),
  ));
}

type Draft = { key: string; label: string; plural: string; aliases: string };

export function VocabularyTab() {
  const queryClient = useQueryClient();
  const account = useQuery({
    queryKey: settingsKeys.account,
    queryFn: () => query('account.me', {}),
  });
  // null = follow the account locale; a pick pins the editor to that locale.
  const [picked, setPicked] = useState<VocabularyLocale | null>(null);
  const locale: VocabularyLocale | null =
    picked ?? (account.data ? localeForCountry(account.data.account.country) : null);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [resetTarget, setResetTarget] = useState<Entry | null>(null);

  const vocabulary = useQuery({
    queryKey: ['vocabulary.get', locale ?? ''],
    enabled: locale !== null,
    queryFn: () => query('vocabulary.get', { locale: locale! }),
  });

  // Covers every vocabulary.get locale, including the inventory useVocabulary key.
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['vocabulary.get'] });

  const save = useMutation({
    mutationFn: (input: { key: string; label: string; plural?: string; aliases: string[] }) =>
      command('vocabulary.set', {
        locale: locale!,
        key: input.key,
        label: input.label,
        ...(input.plural ? { plural: input.plural } : {}),
        aliases: input.aliases,
      }),
    onSuccess: () => {
      setDraft(null);
      return invalidate();
    },
  });
  const reset = useMutation({
    mutationFn: (key: string) => command('vocabulary.reset', { locale: locale!, key }),
    onSuccess: () => {
      setResetTarget(null);
      return invalidate();
    },
  });

  if (account.isPending) {
    return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;
  }
  if (account.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {friendlyError(account.error, 'No pudimos cargar tu cuenta.')}
      </p>
    );
  }

  const entries = vocabulary.data?.entries ?? [];
  const query_ = normalize(search.trim());
  const visible = query_
    ? entries.filter((entry) =>
      [entry.key, entry.label, ...entry.aliases].some((text) => normalize(text).includes(query_)))
    : entries;
  const groups = new Map<string, Entry[]>();
  for (const entry of visible) {
    const domain = domainOf(entry.key);
    const list = groups.get(domain);
    if (list) list.push(entry);
    else groups.set(domain, [entry]);
  }

  const error = save.error ?? reset.error;

  return (
    <div className="space-y-4">
      <p className="max-w-prose text-sm text-muted-foreground">
        Las llaves son estables: solo cambias las palabras (etiqueta, plural y alias), nunca las llaves.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="vocabulary-locale">Idioma</Label>
          <Select
            value={locale ?? ''}
            onValueChange={(value) => setPicked(value as VocabularyLocale)}
          >
            <SelectTrigger id="vocabulary-locale" size="sm" className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(localeLabels) as VocabularyLocale[]).map((value) => (
                <SelectItem key={value} value={value}>{localeLabels[value]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="vocabulary-search">Buscar</Label>
          <Input
            id="vocabulary-search"
            className="w-64"
            autoComplete="off"
            placeholder="Llave, etiqueta o alias"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>

      {vocabulary.isPending && <div aria-busy="true" className="h-64 animate-pulse bg-muted" />}
      {vocabulary.isError && (
        <p role="alert" className="text-sm text-destructive">
          {friendlyError(vocabulary.error, 'No pudimos cargar el vocabulario.')}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {friendlyError(error, 'No pudimos guardar el cambio. Inténtalo de nuevo.')}
        </p>
      )}

      {vocabulary.data && [...groups.entries()].map(([domain, items]) => (
        <section key={domain} aria-label={domain} className="space-y-1">
          <h3 className="font-mono text-xs uppercase tracking-[0.06em] text-muted-foreground">
            {domain}
          </h3>
          <div className="divide-y divide-border border border-border">
            {items.map((entry) => (
              <VocabularyRow
                key={entry.key}
                entry={entry}
                draft={draft?.key === entry.key ? draft : null}
                onDraft={setDraft}
                savePending={save.isPending}
                onSave={(input) => save.mutate(input)}
                onReset={() => setResetTarget(entry)}
                resetPending={reset.isPending}
              />
            ))}
          </div>
        </section>
      ))}

      <ConfirmDialog
        open={resetTarget !== null}
        onOpenChange={(open) => { if (!open) setResetTarget(null); }}
        title="Restablecer palabras"
        description={
          resetTarget
            ? `La llave ${resetTarget.key} vuelve a las palabras base de ${locale ? localeLabels[locale] : ''}. Tu personalización se pierde.`
            : ''
        }
        confirmLabel="Restablecer"
        destructive
        onConfirm={() => resetTarget && reset.mutate(resetTarget.key)}
      />
    </div>
  );
}

function VocabularyRow({
  entry,
  draft,
  onDraft,
  savePending,
  onSave,
  onReset,
  resetPending,
}: {
  entry: Entry;
  draft: Draft | null;
  onDraft: (draft: Draft | null) => void;
  savePending: boolean;
  onSave: (input: { key: string; label: string; plural?: string; aliases: string[] }) => void;
  onReset: () => void;
  resetPending: boolean;
}) {
  if (draft) {
    return (
      <div className="space-y-2 bg-muted/40 p-3">
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`label-${entry.key}`}>Etiqueta</Label>
            <Input
              id={`label-${entry.key}`}
              value={draft.label}
              onChange={(event) => onDraft({ ...draft, label: event.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`plural-${entry.key}`}>Plural</Label>
            <Input
              id={`plural-${entry.key}`}
              value={draft.plural}
              onChange={(event) => onDraft({ ...draft, plural: event.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`aliases-${entry.key}`}>Alias (separados por coma)</Label>
            <Input
              id={`aliases-${entry.key}`}
              value={draft.aliases}
              onChange={(event) => onDraft({ ...draft, aliases: event.target.value })}
            />
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={savePending || draft.label.trim().length === 0}
            onClick={() => onSave({
              key: entry.key,
              label: draft.label.trim(),
              plural: draft.plural.trim() || undefined,
              aliases: parseAliases(draft.aliases),
            })}
          >
            {savePending ? 'Guardando…' : 'Guardar'}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onDraft(null)}>
            Cancelar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3">
      <code className="font-mono text-xs text-muted-foreground">{entry.key}</code>
      <div className="min-w-0 flex-1">
        <span className="text-sm font-medium">{entry.label}</span>
        {entry.plural && (
          <span className="text-sm text-muted-foreground"> · {entry.plural}</span>
        )}
        {entry.aliases.length > 0 && (
          <span className="text-sm text-muted-foreground"> · {entry.aliases.join(', ')}</span>
        )}
      </div>
      {entry.overridden && <Badge variant="secondary">Personalizado</Badge>}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => onDraft({
            key: entry.key,
            label: entry.label,
            plural: entry.plural ?? '',
            aliases: entry.aliases.join(', '),
          })}
        >
          Editar
        </Button>
        {entry.overridden && (
          <Button size="sm" variant="ghost" disabled={resetPending} onClick={onReset}>
            Restablecer
          </Button>
        )}
      </div>
    </div>
  );
}
