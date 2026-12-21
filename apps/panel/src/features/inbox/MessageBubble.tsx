import { Badge } from '../../components/ui/badge';
import { AssistantAvatar, type AvatarMood } from './AssistantAvatar';
import { attachmentKindLabels, leadMessageLabel, messageTime, statusLabel, whoLabel } from './labels';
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
          <time dateTime={message.created_at}>{messageTime(message.created_at)}</time>
          {message.logged && <Badge variant="secondary">Registrado</Badge>}
        </div>
        {message.body ? (
          <p className="mt-1 whitespace-pre-wrap break-words">{message.body}</p>
        ) : message.attachments.length === 0 ? (
          <p className="mt-1 text-xs italic text-muted-foreground">Mensaje sin texto</p>
        ) : null}
        {message.attachments.length > 0 && (
          <ul className="mt-1 space-y-1">
            {message.attachments.map((attachment, index) => {
              const title = attachment.name ?? attachment.caption;
              const kindLabel = attachmentKindLabels[attachment.kind];
              return (
                <li key={`${attachment.url}-${index}`} className="text-sm">
                  <a
                    href={attachment.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-all text-primary underline underline-offset-4"
                  >
                    {title ? `${kindLabel}: ${title}` : kindLabel}
                  </a>
                  {attachment.transcript && (
                    <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                      {attachment.transcript}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {showStatus && status && (
          <p className="mt-1 text-right font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">{status}</p>
        )}
      </div>
    </article>
  );
}
