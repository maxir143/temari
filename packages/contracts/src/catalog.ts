import {
  accountCreate, accountFirstContactSet, accountHumanReplySet, accountLeadRefPolicySet, accountVisitCapacitySet,
} from './commands/account.ts';
import {
  appointmentBook, appointmentCancel, appointmentOutcome, appointmentUpdate, availabilitySet, callLog,
} from './commands/activity.ts';
import { calendarDelete, calendarSet } from './commands/calendar.ts';
import { modelSlotClear, modelSlotSet } from './commands/model-slot.ts';
import { propertyUpsert } from './commands/property.ts';
import { projectUpsert } from './commands/project.ts';
import { zoneDelete, zoneUpsert } from './commands/zone.ts';
import { vocabularyReset, vocabularySet } from './commands/vocabulary.ts';
import { knowledgeDelete, knowledgeUpsert } from './commands/knowledge.ts';
import { mcpServerCreate, mcpServerDelete, mcpServerUpdate } from './commands/mcp-server.ts';
import { metadataSet } from './commands/metadata.ts';
import { csvMappingDelete, csvMappingSave } from './commands/csv.ts';
import {
  csvFileRetag, csvFileRetry, csvFileSettle, csvFileSetStrategy, csvFileStart, csvFileTest,
  csvFileUpload, csvTransformPreview,
} from './commands/csv-file.ts';
import { secretRemove, secretRotate, secretSet } from './commands/secret.ts';
import {
  assistantSchedule,
  leadAssistantClaim,
  leadAssistantRelease,
  leadAssistantResume,
  leadHandoff,
  leadHandoffCheck,
  leadQualify,
  tokenUsageRecord,
} from './commands/assistant.ts';
import {
  assistantConfigCreate, assistantConfigOverwrite, assistantConfigSetActive,
  conversationAssistantRepin,
} from './commands/assistant-config.ts';
import { laneResume } from './commands/lane.ts';
import { eventRetry } from './commands/event.ts';
import {
  messageDelete, messageDelivery, messageEdit, messageLog, messageMediaDescribe, messageReact, messageReceive, messageReply, messageSendEmail, messageTyping,
} from './commands/message.ts';
import {
  conversationEnsure, conversationListenSet, conversationRemember, conversationTag, conversationUntag,
} from './commands/conversation.ts';
import { apikeyIssue, apikeyRevoke } from './commands/apikey.ts';
import { connectionCreate, connectionDisable } from './commands/connection.ts';
import { inboundLoad, inboundReplay, inboundTransform } from './commands/inbound.ts';
import { leadOptIn, leadOptOut, leadOptOutResolve } from './commands/lead-opt-out.ts';
import {
  leadContactSave, leadDiscard, leadIngest, leadInterestSave, leadLog, leadMerge, leadPurge, leadQuestionAnswer,
  leadQuestionSave, leadReopen, leadTrash,
} from './commands/lead.ts';
import { webhookCreate, webhookDelete, webhookFanout } from './commands/webhook.ts';
import { mcpServerList } from './queries/mcp-server.ts';
import { metadataGet } from './queries/metadata.ts';
import { accountMe } from './queries/account-me.ts';
import { assistantConfigList } from './queries/assistant-config.ts';
import { setupStatus } from './queries/setup.ts';
import { apikeyList } from './queries/apikey-list.ts';
import { modelSlotList } from './queries/model-slot.ts';
import { propertyBrief, propertyGet, propertyList, propertySearch } from './queries/property.ts';
import { projectGet, projectList } from './queries/project.ts';
import { zoneList } from './queries/zone.ts';
import { vocabularyGet, vocabularySearch } from './queries/vocabulary.ts';
import { knowledgeList, knowledgeSearch } from './queries/knowledge.ts';
import { csvMappingList } from './queries/csv-mapping.ts';
import { csvFileGet, csvFileList } from './queries/csv-file.ts';
import { importRecords } from './queries/import.ts';
import { secretGet, secretList } from './queries/secret.ts';
import { availabilityList } from './queries/availability.ts';
import { calendarList } from './queries/calendar.ts';
import { connectionList } from './queries/connection.ts';
import { laneList } from './queries/lane-list.ts';
import { eventFailedList } from './queries/event-failed-list.ts';
import { eventList } from './queries/event-list.ts';
import { leadGet } from './queries/lead-get.ts';
import { leadLogList } from './queries/lead-log-list.ts';
import { appointmentList } from './queries/activity.ts';
import { leadList } from './queries/lead-list.ts';
import { leadMessages } from './queries/lead-messages.ts';
import { webhookList } from './queries/webhook-list.ts';
import { usageSummary } from './queries/usage.ts';
import { referenceGet } from './queries/reference.ts';
import { accountCreatedV1 } from './events/account.ts';
import {
  appointmentBookedV1, appointmentCancelledV1, appointmentCompletedV1, appointmentUpdatedV1,
} from './events/activity.ts';
import { assistantDueV1 } from './events/assistant.ts';
import { laneClosedV1, laneOpenedV1 } from './events/lane.ts';
import { inboundBlockedV1, inboundReceivedV1, inboundTransformedV1 } from './events/inbound.ts';
import { csvFileLoadV1 } from './events/csv.ts';
import {
  leadAssistantResumedV1,
  leadContactSavedV1,
  leadHandedOffV1,
  leadHandoffUnansweredV1,
  leadIngestedV1,
  leadMergedV1,
  leadOptedInV1,
  leadOptedOutV1,
  leadOptOutRequestedV1,
  leadOptOutResolvedV1,
  leadQualifiedV1,
  leadQuestionAnsweredV1,
  leadQuestionSavedV1,
  leadReinquiredV1,
  leadStageChangedV1,
} from './events/lead.ts';
import { propertyIngestedV1, propertyUpdatedV1 } from './events/property.ts';
import { projectCreatedV1, projectUpdatedV1 } from './events/project.ts';
import { webhookDeliveryRequestedV1 } from './events/webhook.ts';
import {
  messageDeliveryRequestedV1,
  messageEditedV1,
  messageFailedV1,
  messageReceivedV1,
  messageSentV1,
  messageWithheldV1,
} from './events/message.ts';

export const commands = {
  [accountCreate.name]: accountCreate,
  [accountFirstContactSet.name]: accountFirstContactSet,
  [accountHumanReplySet.name]: accountHumanReplySet,
  [accountLeadRefPolicySet.name]: accountLeadRefPolicySet,
  [accountVisitCapacitySet.name]: accountVisitCapacitySet,
  [secretSet.name]: secretSet,
  [secretRotate.name]: secretRotate,
  [secretRemove.name]: secretRemove,
  [modelSlotSet.name]: modelSlotSet,
  [modelSlotClear.name]: modelSlotClear,
  [propertyUpsert.name]: propertyUpsert,
  [projectUpsert.name]: projectUpsert,
  [zoneUpsert.name]: zoneUpsert,
  [zoneDelete.name]: zoneDelete,
  [vocabularySet.name]: vocabularySet,
  [vocabularyReset.name]: vocabularyReset,
  [knowledgeUpsert.name]: knowledgeUpsert,
  [knowledgeDelete.name]: knowledgeDelete,
  [mcpServerCreate.name]: mcpServerCreate,
  [mcpServerUpdate.name]: mcpServerUpdate,
  [mcpServerDelete.name]: mcpServerDelete,
  [metadataSet.name]: metadataSet,
  [availabilitySet.name]: availabilitySet,
  [calendarSet.name]: calendarSet,
  [calendarDelete.name]: calendarDelete,
  [callLog.name]: callLog,
  [appointmentBook.name]: appointmentBook,
  [appointmentCancel.name]: appointmentCancel,
  [appointmentUpdate.name]: appointmentUpdate,
  [appointmentOutcome.name]: appointmentOutcome,
  [apikeyIssue.name]: apikeyIssue,
  [apikeyRevoke.name]: apikeyRevoke,
  [leadIngest.name]: leadIngest,
  [leadContactSave.name]: leadContactSave,
  [leadInterestSave.name]: leadInterestSave,
  [leadLog.name]: leadLog,
  [leadQuestionSave.name]: leadQuestionSave,
  [leadQuestionAnswer.name]: leadQuestionAnswer,
  [csvMappingSave.name]: csvMappingSave,
  [csvMappingDelete.name]: csvMappingDelete,
  [csvFileUpload.name]: csvFileUpload,
  [csvFileRetag.name]: csvFileRetag,
  [csvFileTest.name]: csvFileTest,
  [csvFileSetStrategy.name]: csvFileSetStrategy,
  [csvFileStart.name]: csvFileStart,
  [csvFileRetry.name]: csvFileRetry,
  [csvTransformPreview.name]: csvTransformPreview,
  [csvFileSettle.name]: csvFileSettle,
  [leadTrash.name]: leadTrash,
  [leadDiscard.name]: leadDiscard,
  [leadReopen.name]: leadReopen,
  [leadMerge.name]: leadMerge,
  [leadPurge.name]: leadPurge,
  [leadOptOut.name]: leadOptOut,
  [leadOptIn.name]: leadOptIn,
  [leadOptOutResolve.name]: leadOptOutResolve,
  [leadQualify.name]: leadQualify,
  [messageReceive.name]: messageReceive,
  [messageLog.name]: messageLog,
  [messageMediaDescribe.name]: messageMediaDescribe,
  [messageReply.name]: messageReply,
  [messageSendEmail.name]: messageSendEmail,
  [messageDelivery.name]: messageDelivery,
  [messageEdit.name]: messageEdit,
  [messageDelete.name]: messageDelete,
  [messageReact.name]: messageReact,
  [messageTyping.name]: messageTyping,
  [conversationEnsure.name]: conversationEnsure,
  [conversationRemember.name]: conversationRemember,
  [conversationTag.name]: conversationTag,
  [conversationUntag.name]: conversationUntag,
  [conversationListenSet.name]: conversationListenSet,
  [leadAssistantClaim.name]: leadAssistantClaim,
  [leadAssistantRelease.name]: leadAssistantRelease,
  [assistantSchedule.name]: assistantSchedule,
  [leadHandoffCheck.name]: leadHandoffCheck,
  [leadHandoff.name]: leadHandoff,
  [leadAssistantResume.name]: leadAssistantResume,
  [tokenUsageRecord.name]: tokenUsageRecord,
  [connectionCreate.name]: connectionCreate,
  [connectionDisable.name]: connectionDisable,
  [inboundTransform.name]: inboundTransform,
  [inboundLoad.name]: inboundLoad,
  [inboundReplay.name]: inboundReplay,
  [webhookCreate.name]: webhookCreate,
  [webhookDelete.name]: webhookDelete,
  [webhookFanout.name]: webhookFanout,
  [laneResume.name]: laneResume,
  [eventRetry.name]: eventRetry,
  [assistantConfigCreate.name]: assistantConfigCreate,
  [assistantConfigOverwrite.name]: assistantConfigOverwrite,
  [assistantConfigSetActive.name]: assistantConfigSetActive,
  [conversationAssistantRepin.name]: conversationAssistantRepin,
};
export const queries = {
  [accountMe.name]: accountMe,
  [assistantConfigList.name]: assistantConfigList,
  [setupStatus.name]: setupStatus,
  [apikeyList.name]: apikeyList,
  [secretGet.name]: secretGet,
  [secretList.name]: secretList,
  [modelSlotList.name]: modelSlotList,
  [propertyBrief.name]: propertyBrief,
  [propertyGet.name]: propertyGet,
  [propertyList.name]: propertyList,
  [propertySearch.name]: propertySearch,
  [projectGet.name]: projectGet,
  [projectList.name]: projectList,
  [zoneList.name]: zoneList,
  [vocabularyGet.name]: vocabularyGet,
  [vocabularySearch.name]: vocabularySearch,
  [knowledgeList.name]: knowledgeList,
  [knowledgeSearch.name]: knowledgeSearch,
  [availabilityList.name]: availabilityList,
  [calendarList.name]: calendarList,
  [connectionList.name]: connectionList,
  [eventList.name]: eventList,
  [eventFailedList.name]: eventFailedList,
  [leadList.name]: leadList,
  [leadGet.name]: leadGet,
  [leadLogList.name]: leadLogList,
  [appointmentList.name]: appointmentList,
  [leadMessages.name]: leadMessages,
  [webhookList.name]: webhookList,
  [mcpServerList.name]: mcpServerList,
  [metadataGet.name]: metadataGet,
  [laneList.name]: laneList,
  [csvMappingList.name]: csvMappingList,
  [csvFileList.name]: csvFileList,
  [csvFileGet.name]: csvFileGet,
  [importRecords.name]: importRecords,
  [usageSummary.name]: usageSummary,
  [referenceGet.name]: referenceGet,
};

export const events = {
  [accountCreatedV1.type]: accountCreatedV1,
  [appointmentBookedV1.type]: appointmentBookedV1,
  [appointmentCancelledV1.type]: appointmentCancelledV1,
  [appointmentUpdatedV1.type]: appointmentUpdatedV1,
  [appointmentCompletedV1.type]: appointmentCompletedV1,
  [assistantDueV1.type]: assistantDueV1,
  [leadIngestedV1.type]: leadIngestedV1,
  [leadReinquiredV1.type]: leadReinquiredV1,
  [leadContactSavedV1.type]: leadContactSavedV1,
  [leadOptOutRequestedV1.type]: leadOptOutRequestedV1,
  [leadOptedOutV1.type]: leadOptedOutV1,
  [leadOptedInV1.type]: leadOptedInV1,
  [leadOptOutResolvedV1.type]: leadOptOutResolvedV1,
  [leadQualifiedV1.type]: leadQualifiedV1,
  [leadQuestionSavedV1.type]: leadQuestionSavedV1,
  [leadQuestionAnsweredV1.type]: leadQuestionAnsweredV1,
  [leadHandedOffV1.type]: leadHandedOffV1,
  [leadHandoffUnansweredV1.type]: leadHandoffUnansweredV1,
  [leadAssistantResumedV1.type]: leadAssistantResumedV1,
  [leadStageChangedV1.type]: leadStageChangedV1,
  [leadMergedV1.type]: leadMergedV1,
  [messageReceivedV1.type]: messageReceivedV1,
  [messageDeliveryRequestedV1.type]: messageDeliveryRequestedV1,
  [messageEditedV1.type]: messageEditedV1,
  [messageSentV1.type]: messageSentV1,
  [messageFailedV1.type]: messageFailedV1,
  [messageWithheldV1.type]: messageWithheldV1,
  [inboundReceivedV1.type]: inboundReceivedV1,
  [inboundTransformedV1.type]: inboundTransformedV1,
  [inboundBlockedV1.type]: inboundBlockedV1,
  [csvFileLoadV1.type]: csvFileLoadV1,
  [propertyIngestedV1.type]: propertyIngestedV1,
  [propertyUpdatedV1.type]: propertyUpdatedV1,
  [projectCreatedV1.type]: projectCreatedV1,
  [projectUpdatedV1.type]: projectUpdatedV1,
  [webhookDeliveryRequestedV1.type]: webhookDeliveryRequestedV1,
  [laneOpenedV1.type]: laneOpenedV1,
  [laneClosedV1.type]: laneClosedV1,
};

export type CommandName = keyof typeof commands;
export type QueryName = keyof typeof queries;
export type EventType = keyof typeof events;

export function isInternalEvent(type: EventType): boolean {
  const event = events[type];
  return 'internal' in event && event.internal === true;
}
