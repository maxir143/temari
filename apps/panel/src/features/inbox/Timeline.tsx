import { useLayoutEffect, useRef } from 'react';
import { Button } from '../../components/ui/button';
import { MessageBubble } from './MessageBubble';
import type { useLeadMessages } from './useLeadMessages';

export function Timeline({ result }: { result: ReturnType<typeof useLeadMessages> }) {
  const {
    messages,
    conversations,
    isPending,
    isError,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
  } = result;

  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const previous = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });
  const channelById = new Map(conversations.map((conversation) => [conversation.id, conversation.channel]));

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (messages.length === 0) {
      previous.current = { height: element.scrollHeight };
      return;
    }
    const first = messages[0]!.id;
    const last = messages[messages.length - 1]!.id;
    if (!previous.current.last) {
      element.scrollTop = element.scrollHeight;
    } else if (first !== previous.current.first && last === previous.current.last) {
      // Older messages were prepended: keep the reader where they were.
      element.scrollTop += element.scrollHeight - previous.current.height;
    } else if (last !== previous.current.last && atBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
    previous.current = { first, last, height: element.scrollHeight };
  }, [messages]);

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Conversación">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-1 py-2">
        <h3 className="text-sm font-medium">Conversación</h3>
        {hasNextPage && (
          <Button
            variant="ghost"
            size="sm"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
          >
            {isFetchingNextPage ? 'Cargando…' : 'Cargar anteriores'}
          </Button>
        )}
      </div>

      <div
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3"
      >
        {isPending && <p role="status" className="p-4 text-center text-sm text-muted-foreground">Cargando mensajes…</p>}
        {isError && (
          <div className="space-y-2 p-4 text-center">
            <p role="alert" className="text-sm text-muted-foreground">No pudimos cargar la conversación.</p>
            <Button variant="outline" onClick={() => void refetch()}>Reintentar</Button>
          </div>
        )}
        {!isPending && !isError && messages.length === 0 && (
          <p className="p-4 text-center font-display text-lg italic text-muted-foreground">Aún no hay mensajes.</p>
        )}
        <div role="list" className="space-y-3">
          {messages.map((message) => (
            <div role="listitem" key={message.id}>
              <MessageBubble
                message={message}
                channel={channelById.get(message.conversation_id) ?? ''}
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
