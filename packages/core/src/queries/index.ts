import type { QueryName } from '@temari/contracts';
import { accountMeHandler } from './account-me.ts';
import { availabilityListHandler } from './availability-list.ts';
import { connectionListHandler } from './connection-list.ts';
import { eventListHandler } from './event-list.ts';
import { importOverviewHandler } from './import-overview.ts';
import { importRecordsHandler } from './import-records.ts';
import { laneListHandler } from './lane-list.ts';
import { leadGetHandler } from './lead-get.ts';
import { leadListHandler } from './lead-list.ts';
import { leadMessagesHandler } from './lead-messages.ts';
import { modelSlotListHandler } from './model-slot.ts';
import { propertyGetHandler, propertyListHandler } from './property.ts';
import { secretGetHandler, secretListHandler } from './secret.ts';
import { webhookListHandler } from './webhook-list.ts';
import type { QueryHandler } from './pipeline.ts';

export const defaultQueryHandlers = {
  'account.me': accountMeHandler,
  'secret.get': secretGetHandler,
  'secret.list': secretListHandler,
  'model_slot.list': modelSlotListHandler,
  'property.get': propertyGetHandler,
  'property.list': propertyListHandler,
  'availability.list': availabilityListHandler,
  'connection.list': connectionListHandler,
  'event.list': eventListHandler,
  'lead.list': leadListHandler,
  'lead.get': leadGetHandler,
  'lead.messages': leadMessagesHandler,
  'webhook.list': webhookListHandler,
  'lane.list': laneListHandler,
  'import.overview': importOverviewHandler,
  'import.records': importRecordsHandler,
} satisfies Record<QueryName, QueryHandler>;
