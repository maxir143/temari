import { leadIngest } from '@temari/contracts';
import { googleAdsWebhook } from './webhook.ts';

type LeadInput = ReturnType<typeof leadIngest.input.parse>;
type Contact = LeadInput['contacts'][number];

const NAME_COLUMNS = ['FULL_NAME', 'FIRST_NAME', 'LAST_NAME'] as const;
const CONTACT_COLUMNS = ['PHONE_NUMBER', 'EMAIL', 'WORK_PHONE', 'WORK_EMAIL'] as const;
const EXTRA_FIELDS = ['form_id', 'campaign_id', 'adgroup_id', 'gcl_id', 'is_test'] as const;

/** Map a Google Ads lead (raw or already stripped of google_key) to lead.ingest input. */
export function googleAdsMapper(payload: unknown): LeadInput {
  const { lead_id, user_column_data, google_key: _secret, ...extra } =
    googleAdsWebhook.parse(payload);

  // Google identifies known fields by column_id; column_name is a user-facing label.
  const columns = new Map<string, string>();
  for (const { column_id, string_value } of user_column_data) {
    columns.set(column_id, string_value.trim());
  }

  const name = columns.get('FULL_NAME')
    || [columns.get('FIRST_NAME'), columns.get('LAST_NAME')].filter(Boolean).join(' ');

  const contacts: Contact[] = [];
  function add(column: typeof CONTACT_COLUMNS[number], kind: Contact['kind'], label?: string) {
    const value = columns.get(column);
    if (!value) return;
    contacts.push(label ? { kind, value, label } : { kind, value });
  }
  add('PHONE_NUMBER', 'phone');
  add('EMAIL', 'email');
  add('WORK_PHONE', 'phone', 'work');
  add('WORK_EMAIL', 'email', 'work');
  if (contacts.length === 0) throw new Error('no phone or email');

  const attributes: Record<string, unknown> = {};
  const consumed = new Set<string>([...NAME_COLUMNS, ...CONTACT_COLUMNS]);
  for (const { column_id, column_name, string_value } of user_column_data) {
    if (!consumed.has(column_id)) attributes[column_name] = string_value;
  }
  for (const field of EXTRA_FIELDS) {
    if (Object.hasOwn(extra, field)) attributes[field] = extra[field];
  }

  return {
    ...(name ? { name } : {}),
    contacts,
    source: 'google_ads',
    source_ref: lead_id,
    attributes,
  };
}
