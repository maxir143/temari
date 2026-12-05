import type { CommandName } from '@temari/contracts';
import type { Handler } from '../pipeline.ts';
import { apikeyIssueHandler } from './apikey-issue.ts';
import { appointmentBookHandler } from './appointment-book.ts';
import { appointmentCancelHandler } from './appointment-cancel.ts';
import { leadAssistantClaimHandler } from './lead-assistant-claim.ts';
import { leadAssistantReleaseHandler } from './lead-assistant-release.ts';
import { leadAssistantResumeHandler } from './lead-assistant-resume.ts';
import { leadHandoffHandler } from './lead-handoff.ts';
import { leadQualifyHandler } from './lead-qualify.ts';
import { modelCallRecordHandler } from './model-call-record.ts';
import { modelSlotClearHandler } from './model-slot-clear.ts';
import { modelSlotSetHandler } from './model-slot-set.ts';
import { propertyMergeHandler } from './property-merge.ts';
import { propertyUpsertHandler } from './property-upsert.ts';
import { availabilitySetHandler } from './availability-set.ts';
import { apikeyRevokeHandler } from './apikey-revoke.ts';
import { authLogoutHandler } from './auth-logout.ts';
import { authOtpRequestHandler } from './auth-otp-request.ts';
import { authOtpVerifyHandler } from './auth-otp-verify.ts';
import { connectionConnectTwilioHandler } from './connection-connect-twilio.ts';
import { connectionCreateHandler } from './connection-create.ts';
import { connectionDisableHandler } from './connection-disable.ts';
import { connectionLeaseMailboxHandler } from './connection-lease-mailbox.ts';
import { connectionLinkEmailHandler } from './connection-link-email.ts';
import { connectionReleaseLeaseHandler } from './connection-release-lease.ts';
import { connectionLinkMetaPageHandler } from './connection-link-meta-page.ts';
import { connectionSetCursorHandler } from './connection-set-cursor.ts';
import { inboundAcceptHandler } from './inbound-accept.ts';
import { inboundMapHandler } from './inbound-map.ts';
import { inboundReplayHandler } from './inbound-replay.ts';
import { leadImportCsvHandler } from './lead-import-csv.ts';
import { leadOptOutHandler } from './lead-opt-out.ts';
import { leadOptOutResolveHandler } from './lead-opt-out-resolve.ts';
import { leadIngestHandler } from './lead-ingest.ts';
import { messageDispatchHandler } from './message-dispatch.ts';
import { messageReceiveHandler } from './message-receive.ts';
import { messageRequeueHandler } from './message-requeue.ts';
import { messageSendHandler } from './message-send.ts';
import { messageStatusHandler } from './message-status.ts';
import { secretRemoveHandler } from './secret-remove.ts';
import { secretRotateHandler } from './secret-rotate.ts';
import { secretSetHandler } from './secret-set.ts';
import { waitlistJoinHandler } from './waitlist-join.ts';
import { webhookCreateHandler } from './webhook-create.ts';
import { webhookDeleteHandler } from './webhook-delete.ts';
import { webhookFanoutHandler } from './webhook-fanout.ts';

export const defaultHandlers = {
  'secret.set': secretSetHandler,
  'secret.rotate': secretRotateHandler,
  'secret.remove': secretRemoveHandler,
  'model_slot.set': modelSlotSetHandler,
  'model_slot.clear': modelSlotClearHandler,
  'property.upsert': propertyUpsertHandler,
  'property.merge': propertyMergeHandler,
  'auth.otp_request': authOtpRequestHandler,
  'auth.otp_verify': authOtpVerifyHandler,
  'auth.logout': authLogoutHandler,
  'apikey.issue': apikeyIssueHandler,
  'apikey.revoke': apikeyRevokeHandler,
  'availability.set': availabilitySetHandler,
  'appointment.book': appointmentBookHandler,
  'appointment.cancel': appointmentCancelHandler,
  'lead.ingest': leadIngestHandler,
  'lead.import_csv': leadImportCsvHandler,
  'lead.opt_out': leadOptOutHandler,
  'lead.opt_out_resolve': leadOptOutResolveHandler,
  'lead.qualify': leadQualifyHandler,
  'lead.assistant_claim': leadAssistantClaimHandler,
  'lead.assistant_release': leadAssistantReleaseHandler,
  'lead.handoff': leadHandoffHandler,
  'lead.assistant_resume': leadAssistantResumeHandler,
  'model_call.record': modelCallRecordHandler,
  'message.send': messageSendHandler,
  'message.dispatch': messageDispatchHandler,
  'message.receive': messageReceiveHandler,
  'message.requeue': messageRequeueHandler,
  'message.status': messageStatusHandler,
  'connection.create': connectionCreateHandler,
  'connection.link_meta_page': connectionLinkMetaPageHandler,
  'connection.link_email': connectionLinkEmailHandler,
  'connection.lease_mailbox': connectionLeaseMailboxHandler,
  'connection.set_cursor': connectionSetCursorHandler,
  'connection.release_lease': connectionReleaseLeaseHandler,
  'connection.disable': connectionDisableHandler,
  'connection.connect_twilio': connectionConnectTwilioHandler,
  'inbound.accept': inboundAcceptHandler,
  'inbound.map': inboundMapHandler,
  'inbound.replay': inboundReplayHandler,
  'waitlist.join': waitlistJoinHandler,
  'webhook.create': webhookCreateHandler,
  'webhook.delete': webhookDeleteHandler,
  'webhook.fanout': webhookFanoutHandler,
} satisfies Record<CommandName, Handler>;
