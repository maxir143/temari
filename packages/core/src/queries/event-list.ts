import { events, eventList, isInternalEvent, type EventType } from '@temari/contracts';
import type { QueryHandler } from './pipeline.ts';

const GROUP_ORDER = ['Leads', 'Citas', 'Mensajes', 'Bajas', 'Sistema', 'Propiedades'];
const OTHER_GROUP = 'Otros';

function rank(label: string): number {
  const index = GROUP_ORDER.indexOf(label);
  return index === -1 ? GROUP_ORDER.length : index;
}

/** The catalog is the only source of event names; metadata on each event supplies UI labels. */
export const eventListHandler: QueryHandler = async (_tx, input) => {
  eventList.input.parse(input);

  const groups = new Map<string, { label: string; events: { value: string; label: string }[] }>();
  for (const [value, event] of Object.entries(events)) {
    if (isInternalEvent(value as EventType)) continue;
    const meta = event as { label?: string; group?: string };
    const group = meta.group ?? OTHER_GROUP;
    const current = groups.get(group) ?? { label: group, events: [] };
    current.events.push({ value, label: meta.label ?? value });
    groups.set(group, current);
  }

  const ordered = [...groups.values()].sort((a, b) => rank(a.label) - rank(b.label));
  return { groups: ordered };
};
