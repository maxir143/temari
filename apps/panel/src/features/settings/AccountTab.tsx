import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { query } from '../../lib/api';
import { timezones } from '../../lib/timezones';
import { countryLabels, roleLabels } from './labels';

export function AccountTab() {
  const account = useQuery({
    queryKey: ['account', 'me'],
    queryFn: () => query('account.me', {}),
  });

  if (account.isPending) {
    return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;
  }
  if (account.isError) {
    return <p role="alert" className="text-sm text-destructive">No pudimos cargar la cuenta.</p>;
  }

  const { account: details, user, role } = account.data;
  const timezoneLabel = timezones[details.country]
    .find((timezone) => timezone.value === details.timezone)?.label ?? details.timezone;

  return (
    <div className="space-y-4">
      <Card>
        <section aria-labelledby="account-agency-heading">
          <CardHeader>
            <CardTitle id="account-agency-heading" className="text-sm font-semibold">Inmobiliaria</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[10rem_1fr] gap-x-6 gap-y-3 text-sm">
              <dt className="text-muted-foreground">Nombre</dt>
              <dd className="text-foreground">{details.name}</dd>
              <dt className="text-muted-foreground">País</dt>
              <dd className="text-foreground">{countryLabels[details.country]}</dd>
              <dt className="text-muted-foreground">Zona horaria</dt>
              <dd className="text-foreground">{timezoneLabel}</dd>
            </dl>
          </CardContent>
        </section>
      </Card>

      <Card>
        <section aria-labelledby="account-user-heading">
          <CardHeader>
            <CardTitle id="account-user-heading" className="text-sm font-semibold">Tu usuario</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[10rem_1fr] gap-x-6 gap-y-3 text-sm">
              <dt className="text-muted-foreground">Correo</dt>
              <dd className="font-mono text-xs text-foreground">{user?.email ?? 'Clave de API'}</dd>
              <dt className="text-muted-foreground">Rol</dt>
              <dd className="text-foreground">{role ? roleLabels[role] : '—'}</dd>
            </dl>
          </CardContent>
        </section>
      </Card>
    </div>
  );
}
