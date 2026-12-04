import { NavLink } from 'react-router';
import { AssistantBadge, StageBadge } from './badges';
import { relativeTime } from './labels';
import type { LeadListItem } from './types';

function leadTitle(lead: LeadListItem): string {
  return lead.name?.trim() || lead.primary_phone || lead.primary_email || 'Lead sin nombre';
}

export function LeadRow({ lead, active }: { lead: LeadListItem; active: boolean }) {
  return (
    <li>
      <NavLink
        to={`/leads/${lead.id}`}
        aria-current={active ? 'page' : undefined}
        className={({ isActive }) =>
          `block rounded-md border px-3 py-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
            isActive || active ? 'border-primary bg-accent' : 'border-transparent hover:bg-muted'
          }`
        }
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate font-medium">{leadTitle(lead)}</span>
          <time className="shrink-0 text-xs text-muted-foreground" dateTime={lead.updated_at}>
            {relativeTime(lead.updated_at)}
          </time>
        </div>
        <p className="mt-1 truncate text-sm text-muted-foreground">
          {lead.last_message
            ? `${lead.last_message.direction === 'outbound' ? 'Tú: ' : ''}${lead.last_message.body}`
            : 'Sin mensajes'}
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <StageBadge stage={lead.stage} />
          <AssistantBadge state={lead.assistant_state} />
        </div>
      </NavLink>
    </li>
  );
}
