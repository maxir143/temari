import type { QueryName } from '@temari/contracts';
import { accountMeHandler } from './account-me.ts';
import { appointmentListHandler } from './appointment-list.ts';
import { assistantConfigListHandler } from './assistant-config-list.ts';
import { apikeyListHandler } from './apikey-list.ts';
import { availabilityListHandler } from './availability-list.ts';
import { calendarListHandler } from './calendar-list.ts';
import { connectionListHandler } from './connection-list.ts';
import { csvMappingListHandler } from './csv-mapping-list.ts';
import { csvFileGetHandler } from './csv-file-get.ts';
import { csvFileListHandler } from './csv-file-list.ts';
import { eventFailedListHandler } from './event-failed-list.ts';
import { eventListHandler } from './event-list.ts';
import { importRecordsHandler } from './import-records.ts';
import { laneListHandler } from './lane-list.ts';
import { leadGetHandler } from './lead-get.ts';
import { leadLogListHandler } from './lead-log-list.ts';
import { leadListHandler } from './lead-list.ts';
import { leadMessagesHandler } from './lead-messages.ts';
import { modelSlotListHandler } from './model-slot.ts';
import { projectGetHandler, projectListHandler } from './project.ts';
import { zoneListHandler } from './zone.ts';
import { propertyBriefHandler } from './property-brief.ts';
import { propertyGetHandler, propertyListHandler, propertySearchHandler } from './property.ts';
import { vocabularyGetHandler, vocabularySearchHandler } from './vocabulary.ts';
import { knowledgeListHandler, knowledgeSearchHandler } from './knowledge.ts';
import { mcpServerListHandler } from './mcp-server-list.ts';
import { metadataGetHandler } from './metadata-get.ts';
import { secretGetHandler, secretListHandler } from './secret.ts';
import { setupStatusHandler } from './setup-status.ts';
import { webhookListHandler } from './webhook-list.ts';
import { usageSummaryHandler } from './usage-summary.ts';
import { referenceGetHandler } from './reference-get.ts';
import type { QueryHandler } from './pipeline.ts';

export const defaultQueryHandlers = {
  'account.me': accountMeHandler,
  'assistant_config.list': assistantConfigListHandler,
  'setup.status': setupStatusHandler,
  'apikey.list': apikeyListHandler,
  'secret.get': secretGetHandler,
  'secret.list': secretListHandler,
  'model_slot.list': modelSlotListHandler,
  'property.brief': propertyBriefHandler,
  'property.get': propertyGetHandler,
  'property.list': propertyListHandler,
  'property.search': propertySearchHandler,
  'project.get': projectGetHandler,
  'project.list': projectListHandler,
  'zone.list': zoneListHandler,
  'vocabulary.get': vocabularyGetHandler,
  'vocabulary.search': vocabularySearchHandler,
  'knowledge.list': knowledgeListHandler,
  'knowledge.search': knowledgeSearchHandler,
  'mcp_server.list': mcpServerListHandler,
  'availability.list': availabilityListHandler,
  'calendar.list': calendarListHandler,
  'connection.list': connectionListHandler,
  'csv_mapping.list': csvMappingListHandler,
  'csv_file.list': csvFileListHandler,
  'csv_file.get': csvFileGetHandler,
  'import.records': importRecordsHandler,
  'event.list': eventListHandler,
  'event.failed_list': eventFailedListHandler,
  'lead.list': leadListHandler,
  'lead.get': leadGetHandler,
  'lead.log_list': leadLogListHandler,
  'appointment.list': appointmentListHandler,
  'lead.messages': leadMessagesHandler,
  'webhook.list': webhookListHandler,
  'lane.list': laneListHandler,
  'usage.summary': usageSummaryHandler,
  'metadata.get': metadataGetHandler,
  'reference.get': referenceGetHandler,
} satisfies Record<QueryName, QueryHandler>;
