import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Skeleton } from '../../components/loading';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { command, query } from '../../lib/api';
import { timezones } from '../../lib/timezones';
import { saveErrorMessage } from './errors';
import { settingsKeys } from './keys';
import { countryLabels, roleLabels } from './labels';

export function AccountTab() {
  const queryClient = useQueryClient();
  const account = useQuery({
    queryKey: settingsKeys.account,
    queryFn: () => query('account.me', {}),
  });
  const updateOtpChannel = useMutation({
    mutationFn: (channel: 'log' | 'webhook') => command('account.otp_channel_set', { channel }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.account }),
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

      <section aria-labelledby="account-otp-heading" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="account-otp-heading" className="text-base font-semibold">Códigos de acceso</h2>
        <div className="space-y-1.5">
          <Label htmlFor="account-otp-channel">Canal de códigos de acceso</Label>
          <Select
            value={details.otp_channel}
            onValueChange={(value) => updateOtpChannel.mutate(value as 'log' | 'webhook')}
            disabled={updateOtpChannel.isPending}
          >
            <SelectTrigger id="account-otp-channel" className="w-full max-w-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="log">Registro del worker</SelectItem>
              <SelectItem value="webhook">Webhook</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">
            El canal Webhook envía el código como evento firmado; necesita una suscripción activa a{' '}
            <code className="font-mono text-xs">temari.auth.otp_requested.v1</code>. Sin suscripción, el código se escribe en el registro del worker.
          </p>
          {updateOtpChannel.error && (
            <p role="alert" className="text-sm text-destructive">
              {saveErrorMessage(updateOtpChannel.error, 'No pudimos guardar el canal de códigos de acceso.')}
            </p>
          )}
        </div>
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
