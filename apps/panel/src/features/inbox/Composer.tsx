import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { ApiError, command, query } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { channelLabel } from './labels';
import { invalidateLead } from './keys';
import type { Conversation, Lead } from './types';

const channels = ['whatsapp', 'sms', 'email'] as const;
type Channel = typeof channels[number];
type Contact = Lead['contacts'][number];

type SendOption = {
  key: string;
  label: string;
  channel: Channel;
  connection_id: string;
  to: string;
};

type ConnectionOption = { id: string; kind: string; status: string; label: string };

const SEND_ERRORS: Record<string, string> = {
  template_required: 'Pasaron más de 24 h desde el último mensaje del lead en WhatsApp. Solo se puede enviar una plantilla aprobada.',
  opted_out: 'Este lead dio de baja. No se le pueden enviar mensajes.',
  opt_out_pending: 'El lead pidió la baja. Resuélvela antes de escribirle.',
  assistant_paused: 'No se pudo enviar: el asistente está en pausa.',
  forbidden: 'No tienes permiso.',
};

function asChannel(value: string): Channel | null {
  return channels.find((channel) => channel === value) ?? null;
}

function primaryContact(contacts: Contact[], kind: Contact['kind']): Contact | undefined {
  return contacts
    .filter((contact) => contact.kind === kind)
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))[0];
}

function conversationOptions(conversations: Conversation[]): SendOption[] {
  return conversations.flatMap((conversation) => {
    const channel = asChannel(conversation.channel);
    if (!channel) return [];
    return [{
      key: `conversation:${conversation.id}`,
      label: `${channelLabel(channel)} · ${conversation.address}`,
      channel,
      connection_id: conversation.connection_id,
      to: conversation.address,
    }];
  });
}

function firstContactOptions(lead: Lead, connections: ConnectionOption[] | undefined): SendOption[] {
  const phone = primaryContact(lead.contacts, 'phone');
  const email = primaryContact(lead.contacts, 'email');
  const options: SendOption[] = [];
  for (const connection of connections ?? []) {
    if (connection.status !== 'active') continue;
    if (connection.kind === 'twilio' && phone) {
      for (const channel of ['whatsapp', 'sms'] as const) {
        options.push({
          key: `new:${channel}:${connection.id}:${phone.id}`,
          label: `${channelLabel(channel)} · ${phone.value} · ${connection.label}`,
          channel,
          connection_id: connection.id,
          to: phone.value,
        });
      }
    }
    if ((connection.kind === 'gmail' || connection.kind === 'outlook') && email) {
      options.push({
        key: `new:email:${connection.id}:${email.id}`,
        label: `${channelLabel('email')} · ${email.value} · ${connection.label}`,
        channel: 'email',
        connection_id: connection.id,
        to: email.value,
      });
    }
  }
  return options;
}

function defaultConversation(conversations: Conversation[]): string | undefined {
  const withInbound = conversations
    .filter((conversation) => conversation.last_inbound_at)
    .sort((a, b) => Date.parse(b.last_inbound_at ?? '') - Date.parse(a.last_inbound_at ?? ''))[0];
  const conversation = withInbound ?? conversations[0];
  return conversation ? `conversation:${conversation.id}` : undefined;
}

function sendError(cause: unknown): string {
  if (cause instanceof ApiError) {
    const key = cause.code === 'send_blocked' ? cause.reason : cause.code;
    if (key && SEND_ERRORS[key]) return SEND_ERRORS[key]!;
  }
  return 'No se pudo enviar.';
}

export function Composer({
  lead,
  conversations,
}: {
  lead: Lead;
  conversations: Conversation[];
}) {
  const [body, setBody] = useState('');
  const [selected, setSelected] = useState('');
  const [error, setError] = useState<string | null>(null);
  const connections = useQuery({
    queryKey: ['connection.list'],
    queryFn: () => query('connection.list', {}),
  });

  const existing = useMemo(() => conversationOptions(conversations), [conversations]);
  const firstContact = useMemo(
    () => firstContactOptions(lead, connections.data?.items),
    [lead, connections.data],
  );
  // A lead with no conversation can still be contacted through an active channel.
  const options = existing.length > 0 ? existing : firstContact;
  const option = options.find((item) => item.key === selected);

  useEffect(() => {
    if (!options.some((item) => item.key === selected)) {
      setSelected(defaultConversation(conversations) ?? options[0]?.key ?? '');
    }
  }, [conversations, options, selected]);

  const send = useMutation({
    mutationFn: (text: string) => {
      if (!option) throw new Error('missing channel');
      return command('message.send', {
        lead_id: lead.id,
        channel: option.channel,
        connection_id: option.connection_id,
        to: option.to,
        body: text,
      }, { 'Idempotency-Key': crypto.randomUUID() });
    },
    onSuccess: async () => {
      setBody('');
      setError(null);
      await invalidateLead(lead.id);
    },
    onError: (cause: unknown) => setError(sendError(cause)),
  });

  const disabled = !body.trim() || !option || send.isPending;

  function submit() {
    if (!disabled) send.mutate(body.trim());
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <section className="shrink-0 space-y-2 border-t border-border bg-card p-3" aria-label="Escribir mensaje">
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Canal"
          className="h-9 max-w-full border border-input bg-transparent px-2 text-sm"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">Elegir canal</option>
          {options.map((item) => (
            <option key={item.key} value={item.key}>{item.label}</option>
          ))}
        </select>
      </div>

      {!connections.isPending && options.length === 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          Conecta un canal en{' '}
          <Link to="/ajustes/fuentes" className="text-primary underline underline-offset-4">
            Ajustes
          </Link>{' '}
          para escribirle.
        </p>
      )}

      <Textarea
        aria-label="Mensaje"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? 'composer-error' : undefined}
        placeholder="Escribe un mensaje…"
        maxLength={10_000}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {error && <p role="alert" id="composer-error" className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button onClick={submit} disabled={disabled}>
          {send.isPending ? 'Enviando…' : 'Enviar'}
        </Button>
        <span className="text-xs text-muted-foreground">Ctrl/⌘ + Enter para enviar</span>
      </div>
      {lead.assistant_state === 'active' && (
        <p className="text-xs text-muted-foreground">
          El asistente sigue activo. Toma el control para que no responda.
        </p>
      )}
    </section>
  );
}
