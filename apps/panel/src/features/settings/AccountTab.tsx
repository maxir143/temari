import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Skeleton } from '../../components/loading';
import { query } from '../../lib/api';
import { timezones } from '../../lib/timezones';
import { settingsKeys } from './keys';
import { countryLabels } from './labels';

export function AccountTab() {
  const account = useQuery({
    queryKey: settingsKeys.account,
    queryFn: () => query('account.me', {}),
  });

  if (account.isPending) {
    return <Skeleton label="Cargando la cuenta…" className="h-48" />;
  }
  if (account.isError) {
    return <p role="alert" className="text-sm text-destructive">No pudimos cargar la cuenta.</p>;
  }

  const { account: details } = account.data;
  const timezoneLabel = timezones[details.country]
    .find((timezone) => timezone.value === details.timezone)?.label ?? details.timezone;

  return (
    <div className="space-y-10">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">
          Los datos de tu inmobiliaria y tu cuenta.
        </p>
        <p className="text-sm text-muted-foreground">
          Estos datos se definieron al crear la cuenta y no se editan desde el panel.
        </p>
      </div>
      <section aria-labelledby="account-agency-heading" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="account-agency-heading" className="text-base font-semibold">Inmobiliaria</h2>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm md:grid-cols-[10rem_1fr]">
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

      <section aria-labelledby="account-email-heading" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="account-email-heading" className="text-base font-semibold">Cuenta</h2>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm md:grid-cols-[10rem_1fr]">
          <dt className="text-muted-foreground">Correo</dt>
          <dd className="min-w-0 break-all font-mono text-xs text-foreground">{details.email}</dd>
        </dl>
      </section>
    </div>
  );
}
