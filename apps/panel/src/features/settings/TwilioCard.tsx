import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { command } from '../../lib/api';
import { ConnectionCard } from './ConnectionCard';
import { saveErrorMessage } from './errors';
import { settingsKeys } from './keys';
import type { ConnectionItem } from './labels';

type Form = {
  name: string;
  account_sid: string;
  auth_token: string;
  whatsapp_from: string;
  sms_from: string;
};

type FieldErrors = Partial<Record<keyof Form, string>>;

const empty: Form = { name: '', account_sid: '', auth_token: '', whatsapp_from: '', sms_from: '' };
const e164 = /^\+[1-9]\d{1,14}$/;
const sid = /^AC[0-9a-f]{32}$/;

export function TwilioCard({
  items,
  busy,
  onDisconnect,
}: {
  items: ConnectionItem[];
  busy: boolean;
  onDisconnect: () => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(empty);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);

  const mutation = useMutation({
    mutationFn: (input: Form) => command('connection.connect_twilio', {
      name: input.name.trim(),
      account_sid: input.account_sid.trim(),
      auth_token: input.auth_token.trim(),
      ...(input.whatsapp_from.trim() ? { whatsapp_from: input.whatsapp_from.trim() } : {}),
      ...(input.sms_from.trim() ? { sms_from: input.sms_from.trim() } : {}),
    }),
    onSuccess: async () => {
      setForm(empty);
      setErrors({});
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: settingsKeys.connections });
    },
  });

  function patch(field: keyof Form, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setSaved(false);
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const next: FieldErrors = {};
    if (!form.name.trim() || form.name.trim().length > 80) next.name = 'Escribe un nombre de hasta 80 caracteres.';
    if (!sid.test(form.account_sid.trim())) next.account_sid = 'Usa un SID AC con 32 hexadecimales en minúsculas.';
    if (!form.auth_token.trim()) next.auth_token = 'Escribe el token de autenticación.';
    if (!form.whatsapp_from.trim() && !form.sms_from.trim()) next.sms_from = 'Indica al menos un número de WhatsApp o SMS.';
    if (form.whatsapp_from.trim() && !e164.test(form.whatsapp_from.trim())) {
      next.whatsapp_from = 'Usa el formato E.164, por ejemplo +...';
    }
    if (form.sms_from.trim() && !e164.test(form.sms_from.trim())) {
      next.sms_from = 'Usa el formato E.164, por ejemplo +...';
    }
    setErrors(next);
    if (Object.keys(next).length === 0) mutation.mutate(form);
  }

  const mutationError = mutation.error
    ? saveErrorMessage(mutation.error, 'No pudimos conectar Twilio. Revisa los datos e inténtalo de nuevo.')
    : null;

  return (
    <ConnectionCard
      title="WhatsApp y SMS (Twilio)"
      items={items}
      busy={busy}
      onDisconnect={onDisconnect}
      action={
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm" disabled={mutation.isPending} aria-label="Configurar Twilio">
              Configurar
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Configurar Twilio</DialogTitle>
              <DialogDescription>
                Usa tu subcuenta de Twilio para escribir a los leads por WhatsApp o SMS.
              </DialogDescription>
            </DialogHeader>
            <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
              <Field id="twilio-name" label="Nombre" value={form.name} error={errors.name} onChange={(value) => patch('name', value)} />
              <Field
                id="twilio-sid"
                label="SID de cuenta"
                value={form.account_sid}
                error={errors.account_sid}
                onChange={(value) => patch('account_sid', value)}
              />
              <Field
                id="twilio-token"
                label="Token de autenticación"
                type="password"
                value={form.auth_token}
                error={errors.auth_token}
                onChange={(value) => patch('auth_token', value)}
              />
              <Field
                id="twilio-whatsapp"
                label="Número de WhatsApp"
                value={form.whatsapp_from}
                error={errors.whatsapp_from}
                onChange={(value) => patch('whatsapp_from', value)}
              />
              <Field
                id="twilio-sms"
                label="Número de SMS"
                value={form.sms_from}
                error={errors.sms_from}
                onChange={(value) => patch('sms_from', value)}
              />
              <div className="flex items-end gap-2 sm:col-span-2">
                <Button type="submit" size="sm" disabled={mutation.isPending}>
                  {mutation.isPending ? 'Conectando…' : 'Conectar Twilio'}
                </Button>
                {saved && <span role="status" className="text-sm text-green">Conexión guardada.</span>}
              </div>
            </form>
            {mutationError && <p role="alert" className="text-sm text-destructive">{mutationError}</p>}
          </DialogContent>
        </Dialog>
      }
    />
  );
}

function Field({ id, label, value, error, onChange, type = 'text' }: {
  id: string;
  label: string;
  value: string;
  error?: string;
  type?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        className={id === 'twilio-sid' || id === 'twilio-token' ? 'font-mono text-xs md:text-xs' : undefined}
        value={value}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
