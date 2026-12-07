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

type Form = { name: string; api_key: string };
type FieldErrors = Partial<Record<keyof Form, string>>;

const empty: Form = { name: '', api_key: '' };

export function EasyBrokerCard({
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
    mutationFn: (input: Form) => command('connection.link_easybroker', {
      ...(input.name.trim() ? { name: input.name.trim() } : {}),
      api_key: input.api_key.trim(),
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
    if (!form.api_key.trim()) next.api_key = 'Escribe la clave de API de EasyBroker.';
    if (form.name.trim().length > 80) next.name = 'Usa un nombre de hasta 80 caracteres.';
    setErrors(next);
    if (Object.keys(next).length === 0) mutation.mutate(form);
  }

  const mutationError = mutation.error
    ? saveErrorMessage(mutation.error, 'No pudimos conectar EasyBroker. Revisa la clave e inténtalo de nuevo.')
    : null;

  return (
    <ConnectionCard
      title="EasyBroker"
      items={items}
      busy={busy}
      onDisconnect={onDisconnect}
      action={
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm" disabled={mutation.isPending} aria-label="Configurar EasyBroker">
              Configurar
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Configurar EasyBroker</DialogTitle>
              <DialogDescription>
                Importa tus propiedades y contactos de EasyBroker a Temari con una clave de API.
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-3" onSubmit={submit}>
              <Field
                id="easybroker-key"
                label="Clave de API"
                type="password"
                value={form.api_key}
                error={errors.api_key}
                onChange={(value) => patch('api_key', value)}
              />
              <Field
                id="easybroker-name"
                label="Nombre (opcional)"
                value={form.name}
                error={errors.name}
                onChange={(value) => patch('name', value)}
              />
              <div className="flex items-end gap-2">
                <Button type="submit" size="sm" disabled={mutation.isPending}>
                  {mutation.isPending ? 'Conectando…' : 'Conectar EasyBroker'}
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
        className={type === 'password' ? 'font-mono text-xs md:text-xs' : undefined}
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
