import { NavLink } from 'react-router';
import { AssistantBadge, StageBadge, TagBadge } from './badges';
import { relativeTime, whoLabel } from './labels';
import type { LeadListItem } from './types';

function leadTitle(lead: LeadListItem): string {
  return lead.name?.trim() || lead.primary_phone || lead.primary_email || 'Lead sin nombre';
}

export function LeadRow({
  lead,
  active,
  onSelect,
}: {
  lead: LeadListItem;
  active: boolean;
  onSelect?: () => void;
}) {
  const who = lead.last_message?.direction === 'outbound' && lead.last_message.actor_type !== 'assistant'
    ? whoLabel(lead.last_message.actor_type)
    : null;
  const rowClass = (selected: boolean) =>
    `block w-full border-b border-hairline px-3 py-2 text-left transition-colors duration-[120ms] ease-out ${
      selected ? 'bg-accent' : 'hover:bg-card'
    }`;
  const content = (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-semibold">{leadTitle(lead)}</span>
        <time className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums" dateTime={lead.updated_at}>
          {relativeTime(lead.updated_at)}
        </time>
      </div>
      <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
        {lead.last_message
          ? `${who ? `${who}: ` : ''}${lead.last_message.body}`
          : 'Sin mensajes'}
      </p>
      <div className="mt-2 flex flex-nowrap items-center gap-1">
        <StageBadge stage={lead.stage} />
        <AssistantBadge state={lead.assistant_state} />
        {lead.tags.map((tag) => <TagBadge key={tag} tag={tag} />)}
      </div>
    </>
  );
  return (
    <li>
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          aria-current={active ? 'true' : undefined}
          className={rowClass(active)}
        >
          {content}
        </button>
      ) : (
        <NavLink
          to={`/conversaciones/${lead.id}`}
          aria-current={active ? 'page' : undefined}
          className={({ isActive }) => rowClass(isActive || active)}
        >
          {content}
        </NavLink>
      )}
    </li>
  );
}
