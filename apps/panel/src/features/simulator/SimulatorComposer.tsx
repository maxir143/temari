import { useMutation } from '@tanstack/react-query';
import { type KeyboardEvent, useState } from 'react';
import { ApiError, command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { invalidateLead } from '../inbox/keys';
import { channelLabel } from '../inbox/labels';

const channels = ['whatsapp', 'sms', 'email'] as const;
type Channel = typeof channels[number];

function errorMessage(cause: unknown): string {
  if (cause instanceof ApiError) {
    // Core sends a Spanish reason for reserved-contact and missing-connection refusals.
    if (cause.code === 'invalid_input' && cause.reason) return cause.reason;
    if (cause.code === 'forbidden') return 'Solo se pueden simular leads de tu cuenta.';
  }
  return 'No se pudo registrar la respuesta.';
}

export function SimulatorComposer({ leadId }: { leadId: string }) {
  const [channel, setChannel] = useState<Channel>('whatsapp');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);

  const receive = useMutation({
    mutationFn: (text: string) => command('message.receive_simulated', {
      lead_id: leadId,
      channel,
      body: text,
    }),
    onSuccess: async () => {
      setBody('');
      setError(null);
      await invalidateLead(leadId);
    },
    onError: (cause: unknown) => setError(errorMessage(cause)),
  });

  const disabled = !body.trim() || receive.isPending;

  function submit() {
    if (!disabled) receive.mutate(body.trim());
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <section className="shrink-0 space-y-2 border-t border-border bg-card p-3" aria-label="Responder como el lead">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="sim-channel" className="text-sm font-medium">Canal</label>
        <select
          id="sim-channel"
          className="h-9 border border-input bg-background px-2 text-sm"
          value={channel}
          onChange={(event) => setChannel(event.target.value as Channel)}
        >
          {channels.map((option) => (
            <option key={option} value={option}>{channelLabel(option)}</option>
          ))}
        </select>
      </div>

      <Textarea
        aria-label="Respuesta del lead"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? 'sim-error' : 'sim-hint'}
        placeholder="Escribe lo que respondería el lead…"
        maxLength={10_000}
        disabled={receive.isPending}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {error && <p role="alert" id="sim-error" className="text-sm text-destructive">{error}</p>}
      <p id="sim-hint" className="text-xs text-muted-foreground">
        Solo funcionan los contactos reservados: @example.com o +52 55 5555 xxxx (teléfono solo en cuentas MX).
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button onClick={submit} disabled={disabled}>
          {receive.isPending ? 'Registrando…' : 'Responder como el lead'}
        </Button>
        <span className="text-xs text-muted-foreground">Ctrl/⌘ + Enter para enviar</span>
      </div>
    </section>
  );
}
