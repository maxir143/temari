import { useLayoutEffect, useRef } from 'react';
import type { MessageChannel } from '@temari/contracts';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { MessageBubble } from './MessageBubble';
import { channelLabel } from './labels';
import type { useLeadMessages } from './useLeadMessages';

const channels: MessageChannel[] = ['whatsapp', 'sms', 'email', 'internal'];

export function Timeline({
  result,
  channel,
  search,
  onChannelChange,
  onSearchChange,
}: {
  result: ReturnType<typeof useLeadMessages>;
  channel: MessageChannel | undefined;
  search: string;
  onChannelChange: (channel: MessageChannel | undefined) => void;
  onSearchChange: (search: string) => void;
}) {
  const {
    messages,
    isPending,
    isError,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
  } = result;
  const filtered = channel !== undefined || search.trim() !== '';

  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const previous = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });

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
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-1 py-2">
        <h3 className="text-sm font-medium">Conversación</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            className="w-56"
            aria-label="Buscar en la conversación"
            placeholder="Buscar en la conversación"
            maxLength={200}
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
          />
          <Select
            value={channel ?? 'all'}
            onValueChange={(value) =>
              onChannelChange(value === 'all' ? undefined : value as MessageChannel)}
          >
            <SelectTrigger aria-label="Canal" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos</SelectItem>
              {channels.map((item) => (
                <SelectItem key={item} value={item}>{channelLabel(item)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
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
          <p className="p-4 text-center font-display text-lg italic text-muted-foreground">
            {filtered ? 'Sin mensajes que coincidan.' : 'Aún no hay mensajes.'}
          </p>
        )}
        <div role="list" className="space-y-3">
          {messages.map((message) => (
            <div role="listitem" key={message.id}>
              <MessageBubble
                message={message}
                channel={message.channel}
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
