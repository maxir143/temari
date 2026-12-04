import { useQuery } from '@tanstack/react-query';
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
    return <div aria-busy="true" className="h-80 animate-pulse rounded-lg bg-muted" />;
  }
  if (account.isError) {
    return (
      <div role="alert" className="space-y-3 rounded-lg border p-6 text-sm">
        <p>{friendlyError(account.error, 'No pudimos cargar tu cuenta.')}</p>
        <Button variant="outline" size="sm" onClick={() => void account.refetch()}>Reintentar</Button>
      </div>
    );
  }
  if (!account.data) {
    return <p className="text-sm text-muted-foreground">Cargando tu cuenta…</p>;
  }
  if (!userId) {
    return (
      <p role="alert" className="rounded-lg border p-6 text-sm text-muted-foreground">
        Tu sesión no está vinculada a un usuario. Inicia sesión de nuevo para editar tu disponibilidad.
      </p>
    );
  }
  if (availability.isError) {
    return (
      <div role="alert" className="space-y-3 rounded-lg border p-6 text-sm">
        <p>{friendlyError(availability.error, 'No pudimos cargar tu disponibilidad.')}</p>
        <Button variant="outline" size="sm" onClick={() => void availability.refetch()}>Reintentar</Button>
      </div>
    );
  }
  if (!availability.data) {
    return <p className="text-sm text-muted-foreground">Cargando tu disponibilidad…</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Define las horas en las que puedes recibir citas. Los agentes solo reservan dentro de estos horarios.
      </p>
      <AvailabilityEditor
        key={userId}
        userId={userId}
        country={account.data.account.country}
        accountTimezone={account.data.account.timezone}
        items={availability.data.items.filter((item) => item.user_id === userId)}
      />
    </div>
  );
}
