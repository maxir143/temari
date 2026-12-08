import { appointmentBook, appointmentCancel, availabilitySet } from './commands/activity.ts';
import { modelSlotClear, modelSlotSet } from './commands/model-slot.ts';
import { propertyMerge, propertyUpsert } from './commands/property.ts';
import { secretRemove, secretRotate, secretSet } from './commands/secret.ts';
import {
  leadAssistantClaim,
  leadAssistantRelease,
  leadAssistantResume,
  leadHandoff,
  leadQualify,
  modelCallRecord,
} from './commands/assistant.ts';
import { laneResume } from './commands/lane.ts';
import { apikeyIssue, apikeyRevoke } from './commands/apikey.ts';
import { authLogout, authOtpRequest, authOtpVerify } from './commands/auth.ts';
import {
  connectionConnectTwilio,
  connectionCreate,
  connectionDisable,
  connectionLeaseMailbox,
  connectionLinkEasyBroker,
  connectionLinkEmail,
  connectionLinkMetaPage,
  connectionReleaseLease,
  connectionSetCursor,
} from './commands/connection.ts';
import {
  inboundAccept, inboundLoad, inboundReplay, inboundSkip, inboundTransform,
} from './commands/inbound.ts';
import { leadImportCsv } from './commands/lead-import.ts';
import { leadOptIn, leadOptOut, leadOptOutResolve } from './commands/lead-opt-out.ts';
import { leadIngest, leadReopen, leadTrash } from './commands/lead.ts';
import { waitlistJoin } from './commands/waitlist.ts';
import { webhookCreate, webhookDelete, webhookFanout } from './commands/webhook.ts';
import {
  messageDispatch,
  messageReceive,
  messageReceiveSimulated,
  messageRequeue,
  messageRetry,
  messageSend,
  messageStatus,
} from './commands/message.ts';
import { accountMe } from './queries/account-me.ts';
import { modelSlotList } from './queries/model-slot.ts';
import { propertyGet, propertyList } from './queries/property.ts';
import { secretGet, secretList } from './queries/secret.ts';
import { availabilityList } from './queries/availability.ts';
import { connectionList } from './queries/connection.ts';
import { importOverview, importRecords } from './queries/import.ts';
import { laneList } from './queries/lane-list.ts';
import { eventList } from './queries/event-list.ts';
import { leadGet } from './queries/lead-get.ts';
import { leadList } from './queries/lead-list.ts';
import { leadMessages } from './queries/lead-messages.ts';
import { webhookList } from './queries/webhook-list.ts';
import { accountCreatedV1 } from './events/account.ts';
import { appointmentBookedV1, appointmentCancelledV1 } from './events/activity.ts';
import { laneClosedV1, laneOpenedV1 } from './events/lane.ts';
import { authOtpRequestedV1 } from './events/auth.ts';
import { connectionMetaPageLinkedV1 } from './events/connection.ts';
import { inboundBlockedV1, inboundReceivedV1, inboundTransformedV1 } from './events/inbound.ts';
import {
  leadAssistantResumedV1,
  leadHandedOffV1,
  leadIngestedV1,
  leadOptedInV1,
  leadOptedOutV1,
  leadOptOutRequestedV1,
  leadOptOutResolvedV1,
  leadQualifiedV1,
  leadReinquiredV1,
  leadStageChangedV1,
} from './events/lead.ts';
import {
  propertyIngestedV1, propertyMergedV1, propertyUpdatedV1,
} from './events/property.ts';
import { webhookDeliveryRequestedV1 } from './events/webhook.ts';
import {
  messageOutboundRequestedV1,
  messageReceivedV1,
  messageStatusChangedV1,
} from './events/message.ts';

export const commands = {
  [secretSet.name]: secretSet,
  [secretRotate.name]: secretRotate,
  [secretRemove.name]: secretRemove,
  [modelSlotSet.name]: modelSlotSet,
  [modelSlotClear.name]: modelSlotClear,
  [propertyUpsert.name]: propertyUpsert,
  [propertyMerge.name]: propertyMerge,
  [availabilitySet.name]: availabilitySet,
  [appointmentBook.name]: appointmentBook,
  [appointmentCancel.name]: appointmentCancel,
  [authOtpRequest.name]: authOtpRequest,
  [authOtpVerify.name]: authOtpVerify,
  [authLogout.name]: authLogout,
  [apikeyIssue.name]: apikeyIssue,
  [apikeyRevoke.name]: apikeyRevoke,
  [leadIngest.name]: leadIngest,
  [leadImportCsv.name]: leadImportCsv,
  [leadTrash.name]: leadTrash,
  [leadReopen.name]: leadReopen,
  [leadOptOut.name]: leadOptOut,
  [leadOptIn.name]: leadOptIn,
  [leadOptOutResolve.name]: leadOptOutResolve,
  [leadQualify.name]: leadQualify,
  [leadAssistantClaim.name]: leadAssistantClaim,
  [leadAssistantRelease.name]: leadAssistantRelease,
  [leadHandoff.name]: leadHandoff,
  [leadAssistantResume.name]: leadAssistantResume,
  [modelCallRecord.name]: modelCallRecord,
  [messageSend.name]: messageSend,
  [messageDispatch.name]: messageDispatch,
  [messageReceive.name]: messageReceive,
  [messageReceiveSimulated.name]: messageReceiveSimulated,
  [messageRequeue.name]: messageRequeue,
  [messageRetry.name]: messageRetry,
  [messageStatus.name]: messageStatus,
  [connectionCreate.name]: connectionCreate,
  [connectionLinkEasyBroker.name]: connectionLinkEasyBroker,
  [connectionLinkMetaPage.name]: connectionLinkMetaPage,
  [connectionLinkEmail.name]: connectionLinkEmail,
  [connectionLeaseMailbox.name]: connectionLeaseMailbox,
  [connectionSetCursor.name]: connectionSetCursor,
  [connectionReleaseLease.name]: connectionReleaseLease,
  [connectionDisable.name]: connectionDisable,
  [connectionConnectTwilio.name]: connectionConnectTwilio,
  [inboundAccept.name]: inboundAccept,
  [inboundTransform.name]: inboundTransform,
  [inboundLoad.name]: inboundLoad,
  [inboundReplay.name]: inboundReplay,
  [inboundSkip.name]: inboundSkip,
  [waitlistJoin.name]: waitlistJoin,
  [webhookCreate.name]: webhookCreate,
  [webhookDelete.name]: webhookDelete,
  [webhookFanout.name]: webhookFanout,
  [laneResume.name]: laneResume,
};
export const queries = {
  [accountMe.name]: accountMe,
  [secretGet.name]: secretGet,
  [secretList.name]: secretList,
  [modelSlotList.name]: modelSlotList,
  [propertyGet.name]: propertyGet,
  [propertyList.name]: propertyList,
  [availabilityList.name]: availabilityList,
  [connectionList.name]: connectionList,
  [eventList.name]: eventList,
  [leadList.name]: leadList,
  [leadGet.name]: leadGet,
  [leadMessages.name]: leadMessages,
  [webhookList.name]: webhookList,
  [importOverview.name]: importOverview,
  [importRecords.name]: importRecords,
  [laneList.name]: laneList,
};

export const events = {
  [accountCreatedV1.type]: accountCreatedV1,
  [appointmentBookedV1.type]: appointmentBookedV1,
  [appointmentCancelledV1.type]: appointmentCancelledV1,
  [leadIngestedV1.type]: leadIngestedV1,
  [leadReinquiredV1.type]: leadReinquiredV1,
  [leadOptOutRequestedV1.type]: leadOptOutRequestedV1,
  [leadOptedOutV1.type]: leadOptedOutV1,
  [leadOptedInV1.type]: leadOptedInV1,
  [leadOptOutResolvedV1.type]: leadOptOutResolvedV1,
  [leadQualifiedV1.type]: leadQualifiedV1,
  [leadHandedOffV1.type]: leadHandedOffV1,
  [leadAssistantResumedV1.type]: leadAssistantResumedV1,
  [leadStageChangedV1.type]: leadStageChangedV1,
  [messageOutboundRequestedV1.type]: messageOutboundRequestedV1,
  [messageReceivedV1.type]: messageReceivedV1,
  [messageStatusChangedV1.type]: messageStatusChangedV1,
  [authOtpRequestedV1.type]: authOtpRequestedV1,
  [connectionMetaPageLinkedV1.type]: connectionMetaPageLinkedV1,
  [inboundReceivedV1.type]: inboundReceivedV1,
  [inboundTransformedV1.type]: inboundTransformedV1,
  [inboundBlockedV1.type]: inboundBlockedV1,
  [propertyIngestedV1.type]: propertyIngestedV1,
  [propertyUpdatedV1.type]: propertyUpdatedV1,
  [propertyMergedV1.type]: propertyMergedV1,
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
