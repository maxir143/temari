import type { QueryName } from '@temari/contracts';
import { accountMeHandler } from './account-me.ts';
import { apikeyListHandler } from './apikey-list.ts';
import { availabilityListHandler } from './availability-list.ts';
import { connectionListHandler } from './connection-list.ts';
import { csvMappingListHandler } from './csv-mapping-list.ts';
import { csvFileGetHandler } from './csv-file-get.ts';
import { csvFileListHandler } from './csv-file-list.ts';
import { eventListHandler } from './event-list.ts';
import { laneListHandler } from './lane-list.ts';
import { leadGetHandler } from './lead-get.ts';
import { leadListHandler } from './lead-list.ts';
import { leadMessagesHandler } from './lead-messages.ts';
import { modelSlotListHandler } from './model-slot.ts';
import { projectGetHandler, projectListHandler } from './project.ts';
import { propertyGetHandler, propertyListHandler } from './property.ts';
import { vocabularyGetHandler } from './vocabulary.ts';
import { secretGetHandler, secretListHandler } from './secret.ts';
import { setupStatusHandler } from './setup-status.ts';
import { webhookListHandler } from './webhook-list.ts';
import type { QueryHandler } from './pipeline.ts';

export const defaultQueryHandlers = {
  'account.me': accountMeHandler,
  'setup.status': setupStatusHandler,
  'apikey.list': apikeyListHandler,
  'secret.get': secretGetHandler,
  'secret.list': secretListHandler,
  'model_slot.list': modelSlotListHandler,
  'property.get': propertyGetHandler,
  'property.list': propertyListHandler,
  'project.get': projectGetHandler,
  'project.list': projectListHandler,
  'vocabulary.get': vocabularyGetHandler,
  'availability.list': availabilityListHandler,
  'connection.list': connectionListHandler,
  'csv_mapping.list': csvMappingListHandler,
  'csv_file.list': csvFileListHandler,
  'csv_file.get': csvFileGetHandler,
  'event.list': eventListHandler,
  'lead.list': leadListHandler,
  'lead.get': leadGetHandler,
  'lead.messages': leadMessagesHandler,
  'webhook.list': webhookListHandler,
  'lane.list': laneListHandler,
} satisfies Record<QueryName, QueryHandler>;
