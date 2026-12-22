import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { zoneUpsert } from '@temari/contracts';
import type { ZoneMember } from '@temari/contracts';
import type { z } from 'zod';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import { DialogFooter } from '../../components/ui/dialog';
import { ApiError, command } from '../../lib/api';
import { inventoryKeys } from './keys';
import { zoneSaveErrorMessage } from './zoneErrors';

type ZoneUpsertInput = z.input<(typeof zoneUpsert)['input']>;

type ZoneFormZone = {
  id: string;
  name: string;
  aliases: string[];
  members: ZoneMember[];
};

type MemberRow = { state: string; city: string; neighborhood: string };

type ErrorTarget =
  | { kind: 'none' }
  | { kind: 'name' }
  | { kind: 'aliases' }
  | { kind: 'member-row'; row: number }
  | { kind: 'member-rows'; rows: number[] }
  | { kind: 'members' };

function initialMembers(members: ZoneMember[] | undefined): MemberRow[] {
  if (!members || members.length === 0) return [{ state: '', city: '', neighborhood: '' }];
  return members.map((member) => ({
    state: member.state ?? '',
    city: member.city ?? '',
    neighborhood: member.neighborhood ?? '',
  }));
}

function validationMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Revisa los datos de la zona.';
  const field = issue.path[0];
  if (field === 'name') return 'El nombre es obligatorio y puede tener hasta 80 caracteres.';
  if (field === 'aliases') return 'Cada alias puede tener hasta 80 caracteres; máximo 20 alias.';
  if (field === 'members') {
    const memberIndex = issue.path[1];
    if (typeof memberIndex === 'number') {
      return `Revisa el lugar ${memberIndex + 1}: cada campo puede tener hasta 120 caracteres.`;
    }
    return 'Agrega al menos un lugar (máximo 100).';
  }
  return 'Revisa los datos de la zona.';
}

function validationTarget(error: z.ZodError): ErrorTarget {
  const issue = error.issues[0];
  if (!issue) return { kind: 'none' };
  const field = issue.path[0];
  if (field === 'name') return { kind: 'name' };
  if (field === 'aliases') return { kind: 'aliases' };
  if (field === 'members') {
    const memberIndex = issue.path[1];
    if (typeof memberIndex === 'number') return { kind: 'member-row', row: memberIndex };
    return { kind: 'members' };
  }
  return { kind: 'none' };
}

function apiErrorTarget(error: unknown): ErrorTarget {
  if (error instanceof ApiError && error.code === 'invalid_input') {
    if (error.reason === 'zone_name_required') return { kind: 'name' };
    if (error.reason === 'zone_members_required') return { kind: 'members' };
  }
  return { kind: 'none' };
}

export function ZoneForm({ zone, onSaved, onCancel }: {
  zone?: ZoneFormZone;
  onSaved: (result: { zone_id: string }) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(zone?.name ?? '');
  const [aliasesText, setAliasesText] = useState(zone?.aliases.join('\n') ?? '');
  const [members, setMembers] = useState<MemberRow[]>(() => initialMembers(zone?.members));
  const [validationError, setValidationError] = useState<{ message: string; target: ErrorTarget } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const mutation = useMutation({
    mutationFn: (input: ZoneUpsertInput) => command('zone.upsert', input),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: inventoryKeys.zones });
      onSaved(result);
    },
  });

  const patchMember = (index: number, patch: Partial<MemberRow>): void => {
    setMembers((current) => current.map((row, rowIndex) => (
      rowIndex === index ? { ...row, ...patch } : row
    )));
  };

  function submit(event: FormEvent): void {
    event.preventDefault();
    setValidationError(null);
    const aliases = aliasesText
      .split(/\r?\n/)
      .map((alias) => alias.trim())
      .filter((alias) => alias.length > 0);
    const builtMembers: ZoneMember[] = members.map((row) => {
      const member: { state?: string; city?: string; neighborhood?: string } = {};
      const state = row.state.trim();
      const city = row.city.trim();
      const neighborhood = row.neighborhood.trim();
      if (state) member.state = state;
      if (city) member.city = city;
      if (neighborhood) member.neighborhood = neighborhood;
      return member;
    });
    const emptyRows = builtMembers.flatMap((member, index) => (
      Object.keys(member).length === 0 ? [index] : []
    ));
    if (emptyRows.length > 0) {
      setValidationError({
        message: 'Cada lugar necesita al menos un valor en Estado, Ciudad o Colonia.',
        target: { kind: 'member-rows', rows: emptyRows },
      });
      return;
    }
    const payload = {
      ...(zone ? { zone_id: zone.id } : {}),
      name: name.trim(),
      aliases,
      members: builtMembers,
    };
    const parsed = zoneUpsert.input.safeParse(payload);
    if (!parsed.success) {
      setValidationError({ message: validationMessage(parsed.error), target: validationTarget(parsed.error) });
      return;
    }
    mutation.mutate(parsed.data as ZoneUpsertInput);
  }

  const errorMessage = validationError?.message
    ?? (mutation.isError ? zoneSaveErrorMessage(mutation.error, 'No pudimos guardar la zona.') : null);
  const errorTarget: ErrorTarget = validationError
    ? validationError.target
    : (mutation.isError ? apiErrorTarget(mutation.error) : { kind: 'none' });
  useEffect(() => {
    if (!validationError && !mutation.isError) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
  }, [validationError, mutation.error, mutation.isError]);

  const errorId = errorMessage ? 'zone-form-error' : undefined;
  const placesError = errorTarget.kind === 'member-row'
    || errorTarget.kind === 'member-rows'
    || errorTarget.kind === 'members';
  const isRowInvalid = (index: number): boolean => (
    errorTarget.kind === 'member-row'
      ? errorTarget.row === index
      : errorTarget.kind === 'member-rows' && errorTarget.rows.includes(index)
  );

  return (
    <form ref={formRef} className="space-y-4" onSubmit={submit} noValidate>
      <div className="grid gap-1.5">
        <Label htmlFor="zone-name">Nombre</Label>
        <Input
          id="zone-name"
          value={name}
          maxLength={80}
          autoFocus
          placeholder="Zona Metro"
          onChange={(event) => setName(event.target.value)}
          aria-invalid={errorTarget.kind === 'name'}
          aria-describedby={errorTarget.kind === 'name' ? errorId : undefined}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="zone-aliases">Alias (uno por línea)</Label>
        <Textarea
          id="zone-aliases"
          value={aliasesText}
          rows={3}
          placeholder={'Metro\nZona urbana'}
          onChange={(event) => setAliasesText(event.target.value)}
          aria-invalid={errorTarget.kind === 'aliases'}
          aria-describedby={errorTarget.kind === 'aliases' ? errorId : undefined}
        />
        <p className="text-xs text-muted-foreground">Opcional; máximo 20 alias.</p>
      </div>
      <fieldset className="space-y-2" aria-describedby={placesError ? errorId : undefined}>
        <legend className="text-sm font-semibold">Lugares</legend>
        <p className="text-xs text-muted-foreground">
          Cada fila necesita al menos un valor. Todos los valores dados deben coincidir con la propiedad.
        </p>
        <div className="hidden gap-2 text-xs text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
          <span>Estado</span>
          <span>Ciudad</span>
          <span>Colonia</span>
          <span className="w-16" />
        </div>
        {members.map((member, index) => (
          <div
            key={index}
            className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
          >
            <Input
              aria-label={`Estado del lugar ${index + 1}`}
              aria-invalid={isRowInvalid(index)}
              aria-describedby={isRowInvalid(index) ? errorId : undefined}
              placeholder="Estado"
              value={member.state}
              maxLength={120}
              onChange={(event) => patchMember(index, { state: event.target.value })}
            />
            <Input
              aria-label={`Ciudad del lugar ${index + 1}`}
              aria-invalid={isRowInvalid(index)}
              aria-describedby={isRowInvalid(index) ? errorId : undefined}
              placeholder="Ciudad"
              value={member.city}
              maxLength={120}
              onChange={(event) => patchMember(index, { city: event.target.value })}
            />
            <Input
              aria-label={`Colonia del lugar ${index + 1}`}
              aria-invalid={isRowInvalid(index)}
              aria-describedby={isRowInvalid(index) ? errorId : undefined}
              placeholder="Colonia"
              value={member.neighborhood}
              maxLength={120}
              onChange={(event) => patchMember(index, { neighborhood: event.target.value })}
            />
            <Button
              variant="outline"
              size="sm"
              aria-label={`Quitar lugar ${index + 1}`}
              disabled={members.length === 1}
              onClick={() => setMembers((current) => current.filter((_, rowIndex) => rowIndex !== index))}
            >
              Quitar
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={members.length >= 100}
          onClick={() => setMembers((current) => [...current, { state: '', city: '', neighborhood: '' }])}
        >
          Agregar lugar
        </Button>
      </fieldset>
      {errorMessage && (
        <p id="zone-form-error" role="alert" className="text-sm text-destructive">{errorMessage}</p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={mutation.isPending} onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending
            ? (zone ? 'Guardando…' : 'Creando…')
            : (zone ? 'Guardar cambios' : 'Crear zona')}
        </Button>
      </DialogFooter>
    </form>
  );
}
