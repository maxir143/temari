import { Mail, MessageCircle, MessageSquare } from 'lucide-react';
import { AssistantAvatar, type AvatarMood } from './AssistantAvatar';
import { channelLabel, messageTime, statusLabel, whoLabel } from './labels';
import type { LeadMessage } from './types';

function messageMood(message: LeadMessage): AvatarMood {
  if (message.status === 'queued' || message.status === 'sending') return 'thinking';
  if (message.status === 'sent' || message.status === 'delivered' || message.status === 'read') return 'success';
  return 'ready';
}

function ChannelIcon({ channel }: { channel: string }) {
  const Icon = channel === 'email' ? Mail : channel === 'sms' ? MessageSquare : MessageCircle;
  return <Icon className="size-3" aria-hidden="true" />;
}

export function MessageBubble({
  message,
  channel,
}: {
  message: LeadMessage;
  channel: string;
}) {
  const outbound = message.direction === 'outbound';
  const who = whoLabel(message.actor_type);
  const status = statusLabel(message);

  return (
    <article className={`flex ${outbound ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] border px-3 py-2 text-sm ${
          outbound
            ? message.actor_type === 'assistant'
              ? 'border-border bg-green-wash'
              : 'border-input bg-card'
            : 'border-border bg-background'
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
          {outbound && message.actor_type === 'assistant' && (
            <AssistantAvatar mood={messageMood(message)} className="size-4" />
          )}
          <ChannelIcon channel={channel} />
          <span>{channel ? channelLabel(channel) : 'Canal desconocido'}</span>
          {who && <span>· {who}</span>}
          <time dateTime={message.created_at}>{messageTime(message.created_at)}</time>
        </div>
        {message.body ? (
          <p className="mt-1 whitespace-pre-wrap break-words">{message.body}</p>
        ) : (
          <p className="mt-1 text-xs italic text-muted-foreground">Mensaje sin texto</p>
        )}
        {status && <p className="mt-1 text-right font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">{status}</p>}
      </div>
    </article>
  );
}
