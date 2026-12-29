import { Badge } from '../../components/ui/badge';
import { AssistantAvatar, type AvatarMood } from './AssistantAvatar';
import {
  channelLabel,
  editedLabel,
  leadMessageLabel,
  mediaTypeLabels,
  messageCategoryLabels,
  messageTime,
  replyQuoteLabel,
  statusLabel,
  whoLabel,
} from './labels';
import type { LeadMessage } from './types';

function messageMood(message: LeadMessage): AvatarMood {
  if (message.status === 'queued' || message.status === 'sending') return 'thinking';
  if (message.status === 'sent' || message.status === 'delivered' || message.status === 'read') return 'success';
  return 'ready';
}

export function MessageBubble({
  message,
  leadName,
  showStatus = true,
}: {
  message: LeadMessage;
  leadName?: string | null;
  showStatus?: boolean;
}) {
  const outbound = message.direction === 'outbound';
  const who = outbound ? whoLabel(message.actor_type) : leadMessageLabel(leadName);
  const channel = channelLabel(message.channel, message.service);
  const status = statusLabel(message);

  return (
    <article className={`flex ${outbound ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] border px-3 py-2 text-sm ${
          outbound
            ? message.actor_type === 'assistant'
              ? 'border-hairline bg-green-wash'
              : 'border-input bg-card'
            : 'border-hairline bg-background'
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
          {outbound && message.actor_type === 'assistant' && (
            <AssistantAvatar mood={messageMood(message)} className="size-4" />
          )}
          {who && <span>{who}</span>}
          {channel && <span>{channel}</span>}
          <time dateTime={message.created_at}>{messageTime(message.created_at)}</time>
          {message.category && message.category !== 'reply' && (
            <Badge variant="outline">{messageCategoryLabels[message.category]}</Badge>
          )}
          {message.logged && <Badge variant="secondary">Registrado</Badge>}
          {message.version > 1 && <Badge variant="outline">{editedLabel(message.version)}</Badge>}
          {message.deleted_at && <Badge variant="outline">Eliminado</Badge>}
        </div>
        {message.reply_to?.text && (
          <p className="mt-1 truncate border-l-2 border-hairline pl-2 text-xs text-muted-foreground">
            {replyQuoteLabel}: {message.reply_to.text}
          </p>
        )}
        {message.body ? (
          <p className={`mt-1 whitespace-pre-wrap break-words${message.deleted_at ? ' text-muted-foreground' : ''}`}>{message.body}</p>
        ) : message.attachments.length === 0 ? (
          <p className="mt-1 text-xs italic text-muted-foreground">Mensaje sin texto</p>
        ) : null}
        {message.attachments.length > 0 && (
          <ul className="mt-1 space-y-1">
            {message.attachments.map((media, index) => {
              const text = media.text;
              const typeLabel = mediaTypeLabels[media.type];
              return (
                <li key={`${media.url}-${index}`} className="text-sm">
                  <a
                    href={media.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-all text-primary underline underline-offset-4"
                  >
                    {text ? `${typeLabel}: ${text}` : typeLabel}
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        {message.reaction && message.reaction.emojis.length > 0 && (
          <p className="mt-1 text-sm">{message.reaction.emojis.join(' ')}</p>
        )}
        {showStatus && status && (
          <p className="mt-1 text-right font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">{status}</p>
        )}
      </div>
    </article>
  );
}
