import { useQuery } from '@tanstack/react-query';
import { Skeleton } from '../../components/loading';
import { Button } from '../../components/ui/button';
import { query } from '../../lib/api';
import { AvailabilityEditor } from './AvailabilityEditor';
import { friendlyError, settingsKeys } from './keys';

export function AvailabilityTab() {
  const account = useQuery({ queryKey: settingsKeys.account, queryFn: () => query('account.me', {}) });
  const userId = account.data?.user?.id;
  const availability = useQuery({
    queryKey: settingsKeys.availability(userId),
    queryFn: () => query('availability.list', { user_id: userId }),
    enabled: Boolean(userId),
  });

  if (account.isPending || (userId && availability.isPending)) {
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
  if (!userId) {
    return (
      <p role="alert" className="border border-hairline p-6 text-sm text-muted-foreground">
        Tu sesión no está vinculada a un usuario. Inicia sesión de nuevo para editar tu disponibilidad.
      </p>
    );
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
        key={userId}
        userId={userId}
        country={account.data.account.country}
        accountTimezone={account.data.account.timezone}
        items={availability.data.items.filter((item) => item.user_id === userId)}
      />
    </section>
  );
}
