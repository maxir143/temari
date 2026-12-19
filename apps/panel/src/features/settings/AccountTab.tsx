import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Skeleton } from '../../components/loading';
import { query } from '../../lib/api';
import { timezones } from '../../lib/timezones';
import { countryLabels, roleLabels } from './labels';

export function AccountTab() {
  const account = useQuery({
    queryKey: ['account', 'me'],
    queryFn: () => query('account.me', {}),
  });

  if (account.isPending) {
    return <Skeleton label="Cargando la cuenta…" className="h-48" />;
  }
  if (account.isError) {
    return <p role="alert" className="text-sm text-destructive">No pudimos cargar la cuenta.</p>;
  }

  const { account: details, user, role } = account.data;
  const timezoneLabel = timezones[details.country]
    .find((timezone) => timezone.value === details.timezone)?.label ?? details.timezone;

  return (
    <div className="space-y-10">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">
          Los datos de tu inmobiliaria y tu usuario.
        </p>
        <p className="text-sm text-muted-foreground">
          Estos datos se definieron al crear la cuenta y no se editan desde el panel.
        </p>
      </div>
      <section aria-labelledby="account-agency-heading" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="account-agency-heading" className="text-base font-semibold">Inmobiliaria</h2>
        <dl className="grid grid-cols-[10rem_1fr] gap-x-6 gap-y-3 text-sm">
          <dt className="text-muted-foreground">Nombre</dt>
          <dd className="text-foreground">{details.name}</dd>
          <dt className="text-muted-foreground">País</dt>
          <dd className="text-foreground">{countryLabels[details.country]}</dd>
          <dt className="text-muted-foreground">Zona horaria</dt>
          <dd className="text-foreground">
            {timezoneLabel}{' '}
            <Link to="/ajustes/disponibilidad" className="ml-2 text-xs text-primary underline underline-offset-4">
              Cambiar en Disponibilidad
            </Link>
          </dd>
        </dl>
      </section>

      <section aria-labelledby="account-user-heading" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="account-user-heading" className="text-base font-semibold">Tu usuario</h2>
        <dl className="grid grid-cols-[10rem_1fr] gap-x-6 gap-y-3 text-sm">
          <dt className="text-muted-foreground">Correo</dt>
          <dd className="font-mono text-xs text-foreground">{user?.email ?? 'Clave de API'}</dd>
          <dt className="text-muted-foreground">Rol</dt>
          <dd className="text-foreground">{role ? roleLabels[role] : '—'}</dd>
        </dl>
      </section>
    </div>
  );
}
