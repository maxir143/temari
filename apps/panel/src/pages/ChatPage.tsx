import { useMutation, useQuery } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { useLeadMessages } from '../features/inbox/useLeadMessages';
import { MessageBubble } from '../features/inbox/MessageBubble';
import { invalidateLead } from '../features/inbox/keys';
import { assistantLabels, relativeTime } from '../features/inbox/labels';
import { ApiError, command, query } from '../lib/api';
import { cn } from '../lib/utils';

/**
 * Chat de prueba: habla con el agente a través de la conversación interna, con los
 * mismos comandos que expone la API. No hay atajo de panel ni canal simulado.
 */
export function ChatPage() {
  const [leadId, setLeadId] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const composer = useRef<HTMLTextAreaElement>(null);

  const leads = useQuery({
    queryKey: ['lead.list', { chat: true }],
    queryFn: () => query('lead.list', {}),
    refetchInterval: 10_000,
  });
  const selected = leadId ?? leads.data?.items[0]?.id ?? null;
  const messages = useLeadMessages(selected ?? '', {}, selected !== null);

  const send = useMutation({
    mutationFn: (input: { lead_id: string; text: string }) =>
      command('message.receive', { lead_id: input.lead_id, body: input.text }),
    onSuccess: async (_result, input) => {
      setBody('');
      await invalidateLead(input.lead_id);
      composer.current?.focus();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = body.trim();
    if (!selected || text === '' || send.isPending) return;
    send.mutate({ lead_id: selected, text });
  }

  const channelById = new Map(
    (messages.conversations ?? []).map((conversation) => [conversation.id, conversation.channel]),
  );
  const active = leads.data?.items.find((lead) => lead.id === selected);
  const error = send.error instanceof ApiError ? send.error.code : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 md:flex-row md:gap-0">
      <section
        aria-label="Leads para probar"
        className="min-h-0 shrink-0 overflow-y-auto border-b border-border md:w-[300px] md:border-b-0 md:border-r"
      >
        <div className="border-b border-border p-4">
          <h1 className="font-display text-2xl font-normal">Chat de prueba</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Escribe como si fueras el lead y mira cómo responde el agente.
          </p>
        </div>
        {leads.isPending && (
          <p role="status" className="p-4 text-sm text-muted-foreground">Cargando leads…</p>
        )}
        {leads.isError && (
          <div className="space-y-2 p-4">
            <p role="alert" className="text-sm text-muted-foreground">No pudimos cargar los leads.</p>
            <Button variant="outline" size="sm" onClick={() => void leads.refetch()}>Reintentar</Button>
          </div>
        )}
        {!leads.isPending && (leads.data?.items.length ?? 0) === 0 && (
          <p className="p-4 text-sm text-muted-foreground">
            Aún no hay leads. Crea uno en Conversaciones para probar el agente.
          </p>
        )}
        <ul aria-label="Leads">
          {(leads.data?.items ?? []).map((lead) => (
            <li key={lead.id}>
              <button
                type="button"
                onClick={() => setLeadId(lead.id)}
                aria-current={lead.id === selected}
                className={cn(
                  'w-full border-b border-border px-4 py-3 text-left text-sm hover:bg-muted',
                  lead.id === selected && 'bg-muted',
                )}
              >
                <span className="block truncate font-medium">{lead.name ?? 'Lead sin nombre'}</span>
                <span className="block truncate font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
                  {assistantLabels[lead.assistant_state]} · {relativeTime(lead.updated_at)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Conversación" className="flex min-h-0 flex-1 flex-col">
        {active && (
          <div className="shrink-0 border-b border-border px-4 py-2">
            <p className="text-sm font-medium">{active.name ?? 'Lead sin nombre'}</p>
            <p className="font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
              {assistantLabels[active.assistant_state]}
            </p>
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          {!selected && (
            <p className="p-6 text-center font-display text-lg italic text-muted-foreground">
              Elige un lead para empezar.
            </p>
          )}
          {selected && messages.messages.length === 0 && !messages.isPending && (
            <p className="p-6 text-center font-display text-lg italic text-muted-foreground">
              Aún no hay mensajes. Escribe el primero.
            </p>
          )}
          {messages.messages.map((message) => (
            <MessageBubble
              key={message.id}
              message={message}
              channel={channelById.get(message.conversation_id) ?? 'internal'}
            />
          ))}
        </div>

        <form onSubmit={submit} className="shrink-0 space-y-2 border-t border-border p-3">
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error === 'forbidden'
                ? 'El agente no puede escribir en esta conversación (baja o lead descartado).'
                : 'No pudimos enviar el mensaje.'}
            </p>
          )}
          <Textarea
            ref={composer}
            value={body}
            maxLength={2000}
            placeholder="Escribe como el lead…"
            aria-label="Mensaje del lead"
            disabled={!selected}
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey) return;
              event.preventDefault();
              const text = body.trim();
              if (selected && text !== '' && !send.isPending) {
                send.mutate({ lead_id: selected, text });
              }
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
              <MessageCircle className="size-3" aria-hidden="true" /> Conversación interna
            </p>
            <Button type="submit" disabled={!selected || body.trim() === '' || send.isPending}>
              {send.isPending ? 'Enviando…' : 'Enviar'}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
