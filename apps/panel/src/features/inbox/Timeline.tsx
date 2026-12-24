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
import { useMessageScroll } from './useMessageScroll';
import type { useLeadMessages } from './useLeadMessages';

const channels: MessageChannel[] = ['chat', 'email', 'voice'];

export function Timeline({
  result,
  leadName,
  channel,
  search,
  onChannelChange,
  onSearchChange,
}: {
  result: ReturnType<typeof useLeadMessages>;
  leadName?: string | null;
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
  const lastOutboundId = [...messages].reverse().find((message) => message.direction === 'outbound')?.id;

  const { scroller, onScroll } = useMessageScroll(messages);

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Conversación">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline px-1 py-2">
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
              <SelectItem value="all">Todos los canales</SelectItem>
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
        onScroll={onScroll}
        tabIndex={0}
        role="region"
        aria-label="Mensajes de la conversación"
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3"
      >
        {isPending && (
          <div role="status" aria-busy="true">
            <span className="sr-only">Cargando mensajes…</span>
            <div aria-hidden="true" className="animate-pulse space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className={i % 2 === 0 ? 'flex justify-start' : 'flex justify-end'}>
                  <div className="h-16 w-2/3 max-w-[85%] bg-foreground/10" />
                </div>
              ))}
            </div>
          </div>
        )}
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
                leadName={leadName}
                showStatus={message.status === 'failed' || message.id === lastOutboundId}
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
