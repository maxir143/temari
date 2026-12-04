import { leadIngest } from '@temari/contracts';
import type { MetaGraphLead } from './graph.ts';

type LeadInput = ReturnType<typeof leadIngest.input.parse>;
type Contact = LeadInput['contacts'][number];

const NAME_FIELDS = ['full_name', 'first_name', 'last_name'] as const;
const CONTACT_FIELDS = ['email', 'phone_number', 'work_email', 'work_phone_number'] as const;
const GRAPH_FIELDS = ['form_id', 'ad_id', 'campaign_id', 'is_organic'] as const;

/** Map a Graph lead response to lead.ingest input. */
export function metaLeadMapper(lead: MetaGraphLead): LeadInput {
  const fields = new Map<string, string>();
  for (const { name, values } of lead.field_data) {
    const value = values[0];
    if (value === undefined || value === '') continue;
    fields.set(name, String(value));
  }

  const name = fields.get('full_name')
    || [fields.get('first_name'), fields.get('last_name')].filter(Boolean).join(' ')
    || undefined;

  const contacts: Contact[] = [];
  function add(field: typeof CONTACT_FIELDS[number], kind: Contact['kind'], label?: string) {
    const value = fields.get(field);
    if (!value) return;
    contacts.push(label ? { kind, value, label } : { kind, value });
  }
  add('email', 'email');
  add('phone_number', 'phone');
  add('work_email', 'email', 'work');
  add('work_phone_number', 'phone', 'work');
  if (contacts.length === 0) throw new Error('no phone or email');

  const attributes: Record<string, unknown> = {};
  const consumed = new Set<string>([...NAME_FIELDS, ...CONTACT_FIELDS]);
  for (const [field, value] of fields) {
    if (!consumed.has(field)) attributes[field] = value;
  }
  for (const field of GRAPH_FIELDS) {
    if (lead[field] !== undefined) attributes[field] = lead[field];
  }

  return {
    ...(name ? { name } : {}),
    contacts,
    source: 'meta_lead_ads',
    source_ref: lead.id,
    attributes,
  };
}
