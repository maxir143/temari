import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Skeleton } from '../../components/loading';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { command, query } from '../../lib/api';
import { AvailabilityEditor } from './AvailabilityEditor';
import { saveErrorMessage } from './errors';
import { friendlyError, settingsKeys } from './keys';

function VisitCapacityForm({ initial }: { initial: number }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(String(initial));
  const [localError, setLocalError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const mutation = useMutation({
    mutationFn: (visit_capacity: number) => command('account.visit_capacity_set', { visit_capacity }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: settingsKeys.account });
      setSaved(true);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const visitCapacity = Number(value);
    if (!Number.isInteger(visitCapacity) || visitCapacity < 1 || visitCapacity > 50) {
      setLocalError('El número de visitas simultáneas debe estar entre 1 y 50.');
      return;
    }
    setLocalError(null);
    setSaved(false);
    mutation.mutate(visitCapacity);
  }

  const errorMessage = localError
    ?? (mutation.error
      ? saveErrorMessage(mutation.error, 'No pudimos guardar las visitas simultáneas.')
      : null);

  return (
    <form className="space-y-2" onSubmit={submit} noValidate>
      <Label htmlFor="visit-capacity">Visitas simultáneas</Label>
      <p id="visit-capacity-help" className="text-sm text-muted-foreground">
        Cuántas citas pueden coincidir en el mismo horario en el calendario de la cuenta.
      </p>
      <Input
        id="visit-capacity"
        type="number"
        min={1}
        max={50}
        value={value}
        aria-invalid={errorMessage ? true : undefined}
        aria-describedby={errorMessage ? 'visit-capacity-help visit-capacity-error' : 'visit-capacity-help'}
        className="sm:max-w-xs"
        onChange={(event) => { setValue(event.target.value); setSaved(false); }}
      />
      {errorMessage && (
        <p id="visit-capacity-error" role="alert" className="text-sm text-destructive">
          {errorMessage}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Guardando…' : 'Guardar capacidad'}
        </Button>
        {saved && <span role="status" className="text-sm text-green">Visitas simultáneas guardadas.</span>}
      </div>
    </form>
  );
}

export function AvailabilityTab() {
  const account = useQuery({ queryKey: settingsKeys.account, queryFn: () => query('account.me', {}) });
  const availability = useQuery({
    queryKey: settingsKeys.availability,
    queryFn: () => query('availability.list', {}),
  });

  if (account.isPending || availability.isPending) {
    return <Skeleton label="Cargando tu disponibilidad…" className="h-80" />;
  }
  if (account.isError) {
    return (
      <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
        <p>{friendlyError(account.error, 'No pudimos cargar tu cuenta.')}</p>
        <Button variant="outline" size="sm" onClick={() => void account.refetch()}>Reintentar</Button>
      </div>
    );
  }
  if (!account.data) {
    return <Skeleton label="Cargando tu cuenta…" className="h-4 w-40" />;
  }
  if (availability.isError) {
    return (
      <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
        <p>{friendlyError(availability.error, 'No pudimos cargar tu disponibilidad.')}</p>
        <Button variant="outline" size="sm" onClick={() => void availability.refetch()}>Reintentar</Button>
      </div>
    );
  }
  if (!availability.data) {
    return <Skeleton label="Cargando tu disponibilidad…" className="h-4 w-48" />;
  }

  return (
    <section aria-labelledby="disponibilidad-title" className="border-t border-foreground pt-4 space-y-4">
      <div>
        <h2 id="disponibilidad-title" className="text-base font-semibold">Horario semanal</h2>
        <p className="text-sm text-muted-foreground">
          Define las horas en las que puedes recibir citas. Los agentes solo reservan dentro de estos horarios.
        </p>
      </div>
      <AvailabilityEditor
        key={account.data.account.id}
        country={account.data.account.country}
        accountTimezone={account.data.account.timezone}
        items={availability.data.items}
      />
      <div className="border-t border-hairline pt-4">
        <VisitCapacityForm initial={account.data.account.visit_capacity} />
      </div>
    </section>
  );
}
