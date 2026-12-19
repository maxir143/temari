import { useMutation, useQuery } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Skeleton } from '../components/loading';
import { PageHeader } from '../components/page-header';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { AssistantAvatar } from '../features/inbox/AssistantAvatar';
import { AssistantBadge } from '../features/inbox/badges';
import { useMessageScroll } from '../features/inbox/useMessageScroll';
import { useLeadMessages } from '../features/inbox/useLeadMessages';
import { MessageBubble } from '../features/inbox/MessageBubble';
import { LeadRow } from '../features/inbox/LeadRow';
import { invalidateLead } from '../features/inbox/keys';
import { takeoverChatCopy } from '../features/inbox/labels';
import { settingsKeys } from '../features/settings/keys';
import { ApiError, command, query } from '../lib/api';

/**
 * Chat de prueba: habla con el agente a través de la conversación interna, con los
 * mismos comandos que expone la API. No hay atajo de panel ni canal simulado.
 */
export function ChatPage() {
  const [leadId, setLeadId] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const composer = useRef<HTMLTextAreaElement>(null);
  const leadList = useRef<HTMLUListElement>(null);

  const leads = useQuery({
    queryKey: ['lead.list', { chat: true }],
    queryFn: () => query('lead.list', {}),
    refetchInterval: 10_000,
  });
  const selected = leadId ?? leads.data?.items[0]?.id ?? null;
  useEffect(() => {
    if (!selected) return;
    leadList.current
      ?.querySelector('button[aria-current="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const messages = useLeadMessages(selected ?? '', {}, selected !== null);
  const setup = useQuery({
    queryKey: settingsKeys.setupStatus,
    queryFn: () => query('setup.status', {}),
  });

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

  const active = leads.data?.items.find((lead) => lead.id === selected);
  const { scroller, onScroll } = useMessageScroll(messages.messages);
  const lastMessage = messages.messages.at(-1);
  const lastOutboundId = [...messages.messages].reverse().find((message) => message.direction === 'outbound')?.id;
  const awaitingReply = active?.assistant_state === 'active' && lastMessage?.direction === 'inbound';
  const chatModelConfigured = setup.data?.steps.find((step) => step.key === 'model_configured')?.done ?? false;
  const [replyTimedOut, setReplyTimedOut] = useState(false);
  const lastMessageId = lastMessage?.id;
  const lastMessageAt = lastMessage?.created_at;
  useEffect(() => {
    if (!awaitingReply || !lastMessageAt) {
      setReplyTimedOut(false);
      return;
    }
    const remaining = 60_000 - (Date.now() - Date.parse(lastMessageAt));
    if (remaining <= 0) {
      setReplyTimedOut(true);
      return;
    }
    setReplyTimedOut(false);
    const timer = setTimeout(() => setReplyTimedOut(true), remaining);
    return () => clearTimeout(timer);
  }, [awaitingReply, lastMessageId, lastMessageAt]);
  const error = send.error instanceof ApiError ? send.error.code : null;
  const stateNotice =
    active?.assistant_state === 'handoff'
      ? takeoverChatCopy
      : active?.assistant_state === 'opted_out'
        ? 'Este lead dio de baja: el asistente no le enviará mensajes.'
        : 'El asistente está en pausa para este lead: no responderá. Reactívalo desde Conversaciones.';

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 md:flex-row md:gap-0">
      <section
        aria-label="Leads para probar"
        className="flex min-h-0 shrink-0 flex-col border-b border-hairline md:w-[380px] md:border-b-0 md:border-r"
      >
        <PageHeader
          title="Chat de prueba"
          description="Escribe como si fueras el lead y mira cómo responde el agente."
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {leads.isPending && (
            <Skeleton label="Cargando leads…" className="space-y-4 p-4">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="space-y-1.5">
                  <div className="h-4 w-2/3 bg-foreground/10" />
                  <div className="h-3 w-1/2 bg-foreground/10" />
                </div>
              ))}
            </Skeleton>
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
          {(leads.data?.items.length ?? 0) > 0 && (
            <div className="p-2">
              <ul aria-label="Leads" ref={leadList}>
                {(leads.data?.items ?? []).map((lead) => (
                  <LeadRow key={lead.id} lead={lead} active={lead.id === selected} onSelect={() => setLeadId(lead.id)} />
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      <section aria-label="Conversación" className="flex min-h-0 flex-1 flex-col">
        {active && (
          <div className="shrink-0 border-b border-hairline px-4 py-2">
            <p className="font-display text-lg font-extrabold tracking-[-0.02em]">
              {active.name ?? 'Lead sin nombre'}
            </p>
            <div className="flex items-center gap-2">
              <AssistantBadge state={active.assistant_state} />
              {setup.isSuccess && !chatModelConfigured && (
                <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
                  sin modelo
                </span>
              )}
            </div>
          </div>
        )}

        <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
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
              leadName={active?.name}
              showStatus={message.status === 'failed' || message.id === lastOutboundId}
            />
          ))}
          {awaitingReply && setup.isSuccess && chatModelConfigured && (
            replyTimedOut ? (
              <p role="status" className="text-sm text-muted-foreground">
                El asistente no respondió. Revisa el modelo en Ajustes › Claves y modelos.
              </p>
            ) : (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <AssistantAvatar mood="thinking" className="size-4" />
                El asistente está respondiendo…
              </p>
            )
          )}
        </div>

        {setup.isSuccess && !chatModelConfigured && (
          <p role="status" className="shrink-0 border-t border-destructive px-3 py-2 text-sm text-destructive">
            Sin modelo de chat configurado: el asistente no responderá. Configúralo en{' '}
            <Link to="/ajustes/claves" className="text-primary underline underline-offset-4">
              Ajustes → Claves y modelos
            </Link>.
          </p>
        )}

        {active && active.assistant_state !== 'active' && (!setup.isSuccess || chatModelConfigured) && (
          <p role="status" className="shrink-0 border-t border-hairline px-3 py-2 text-sm text-muted-foreground">
            {stateNotice}
          </p>
        )}

        <form onSubmit={submit} className="shrink-0 space-y-2 border-t border-hairline p-3">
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
            placeholder={
              active && active.assistant_state !== 'active'
                ? 'Escribe como el lead (simulación; el asistente no responderá)'
                : 'Escribe como el lead…'
            }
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
              <span className="before:content-['·'] before:px-1.5">Enter envía · Shift+Enter nueva línea</span>
            </p>
            <Button
              type="submit"
              variant={body.trim() ? 'default' : 'outline'}
              disabled={!selected || body.trim() === '' || send.isPending}
            >
              {send.isPending ? 'Enviando…' : 'Enviar'}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
