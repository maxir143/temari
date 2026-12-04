import type { QueryName } from '@temari/contracts';
import { accountMeHandler } from './account-me.ts';
import { assistantKeyGetHandler } from './assistant-key.ts';
import { availabilityListHandler } from './availability-list.ts';
import { connectionListHandler } from './connection-list.ts';
import { leadGetHandler } from './lead-get.ts';
import { leadListHandler } from './lead-list.ts';
import { leadMessagesHandler } from './lead-messages.ts';
import { webhookListHandler } from './webhook-list.ts';
import type { QueryHandler } from './pipeline.ts';

export const defaultQueryHandlers = {
  'account.me': accountMeHandler,
  'assistant_key.get': assistantKeyGetHandler,
  'availability.list': availabilityListHandler,
  'connection.list': connectionListHandler,
  'lead.list': leadListHandler,
  'lead.get': leadGetHandler,
  'lead.messages': leadMessagesHandler,
  'webhook.list': webhookListHandler,
} satisfies Record<QueryName, QueryHandler>;
