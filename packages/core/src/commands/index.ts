import type { CommandName } from '@temari/contracts';
import { createOtpHasher } from '../identity.ts';
import type { Handler } from '../pipeline.ts';
import type { SecretKey } from '../secrets.ts';
import { apikeyIssueHandler } from './apikey-issue.ts';
import { appointmentBookHandler } from './appointment-book.ts';
import { appointmentCancelHandler } from './appointment-cancel.ts';
import { createAuthOtpRequestHandler } from './auth-otp-request.ts';
import { createAuthOtpVerifyHandler } from './auth-otp-verify.ts';
import { createConnectionConnectTwilioHandler } from './connection-connect-twilio.ts';
import { connectionCreateHandler } from './connection-create.ts';
import { connectionDisableHandler } from './connection-disable.ts';
import { connectionLeaseMailboxHandler } from './connection-lease-mailbox.ts';
import { createConnectionLinkEasyBrokerHandler } from './connection-link-easybroker.ts';
import { connectionLinkEmailHandler } from './connection-link-email.ts';
import { connectionReleaseLeaseHandler } from './connection-release-lease.ts';
import { connectionLinkMetaPageHandler } from './connection-link-meta-page.ts';
import { connectionSetCursorHandler } from './connection-set-cursor.ts';
import { inboundAcceptHandler } from './inbound-accept.ts';
import { inboundLoadHandler } from './inbound-load.ts';
import { inboundReplayHandler } from './inbound-replay.ts';
import { inboundSkipHandler } from './inbound-skip.ts';
import { inboundTransformHandler } from './inbound-transform.ts';
import { laneResumeHandler } from './lane-resume.ts';
import { leadImportCsvHandler } from './lead-import-csv.ts';
import { leadOptInHandler } from './lead-opt-in.ts';
import { leadOptOutHandler } from './lead-opt-out.ts';
import { leadOptOutResolveHandler } from './lead-opt-out-resolve.ts';
import { leadIngestHandler } from './lead-ingest.ts';
import { leadReopenHandler } from './lead-reopen.ts';
import { leadTrashHandler } from './lead-trash.ts';
import { leadAssistantClaimHandler } from './lead-assistant-claim.ts';
import { leadAssistantReleaseHandler } from './lead-assistant-release.ts';
import { leadAssistantResumeHandler } from './lead-assistant-resume.ts';
import { leadHandoffHandler } from './lead-handoff.ts';
import { leadQualifyHandler } from './lead-qualify.ts';
import { messageDispatchHandler } from './message-dispatch.ts';
import { messageReceiveHandler } from './message-receive.ts';
import { messageReceiveSimulatedHandler } from './message-receive-simulated.ts';
import { messageRequeueHandler } from './message-requeue.ts';
import { messageRetryHandler } from './message-retry.ts';
import { messageSendHandler } from './message-send.ts';
import { messageStatusHandler } from './message-status.ts';
import { modelCallRecordHandler } from './model-call-record.ts';
import { modelSlotClearHandler } from './model-slot-clear.ts';
import { modelSlotSetHandler } from './model-slot-set.ts';
import { propertyMergeHandler } from './property-merge.ts';
import { propertyUpsertHandler } from './property-upsert.ts';
import { availabilitySetHandler } from './availability-set.ts';
import { apikeyRevokeHandler } from './apikey-revoke.ts';
import { authLogoutHandler } from './auth-logout.ts';
import { secretRemoveHandler } from './secret-remove.ts';
import { createSecretRotateHandler } from './secret-rotate.ts';
import { createSecretSetHandler } from './secret-set.ts';
import { waitlistJoinHandler } from './waitlist-join.ts';
import { createWebhookCreateHandler } from './webhook-create.ts';
import { webhookDeleteHandler } from './webhook-delete.ts';
import { webhookFanoutHandler } from './webhook-fanout.ts';

export type DefaultHandlersConfig = {
  secretsKey: SecretKey;
  signupAllowlist?: string;
  allowPrivateWebhook?: boolean;
};

/** One config style for every configured handler. Apps pass this into executeCommand. */
export function createDefaultHandlers(config: DefaultHandlersConfig): Record<CommandName, Handler> {
  const otpHash = createOtpHasher(config.secretsKey);
  return {
    'secret.set': createSecretSetHandler(config),
    'secret.rotate': createSecretRotateHandler(config),
    'secret.remove': secretRemoveHandler,
    'model_slot.set': modelSlotSetHandler,
    'model_slot.clear': modelSlotClearHandler,
    'property.upsert': propertyUpsertHandler,
    'property.merge': propertyMergeHandler,
    'auth.otp_request': createAuthOtpRequestHandler({ ...config, otpHash }),
    'auth.otp_verify': createAuthOtpVerifyHandler({ ...config, otpHash }),
    'auth.logout': authLogoutHandler,
    'apikey.issue': apikeyIssueHandler,
    'apikey.revoke': apikeyRevokeHandler,
    'availability.set': availabilitySetHandler,
    'appointment.book': appointmentBookHandler,
    'appointment.cancel': appointmentCancelHandler,
    'lead.ingest': leadIngestHandler,
    'lead.import_csv': leadImportCsvHandler,
    'lead.trash': leadTrashHandler,
    'lead.reopen': leadReopenHandler,
    'lead.opt_out': leadOptOutHandler,
    'lead.opt_in': leadOptInHandler,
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
    'message.receive_simulated': messageReceiveSimulatedHandler,
    'message.requeue': messageRequeueHandler,
    'message.retry': messageRetryHandler,
    'message.status': messageStatusHandler,
    'connection.create': connectionCreateHandler,
    'connection.link_easybroker': createConnectionLinkEasyBrokerHandler(config),
    'connection.link_meta_page': connectionLinkMetaPageHandler,
    'connection.link_email': connectionLinkEmailHandler,
    'connection.lease_mailbox': connectionLeaseMailboxHandler,
    'connection.set_cursor': connectionSetCursorHandler,
    'connection.release_lease': connectionReleaseLeaseHandler,
    'connection.disable': connectionDisableHandler,
    'connection.connect_twilio': createConnectionConnectTwilioHandler(config),
    'inbound.accept': inboundAcceptHandler,
    'inbound.transform': inboundTransformHandler,
    'inbound.load': inboundLoadHandler,
    'inbound.replay': inboundReplayHandler,
    'inbound.skip': inboundSkipHandler,
    'waitlist.join': waitlistJoinHandler,
    'webhook.create': createWebhookCreateHandler({
      secretsKey: config.secretsKey,
      allowPrivate: config.allowPrivateWebhook ?? false,
    }),
    'webhook.delete': webhookDeleteHandler,
    'webhook.fanout': webhookFanoutHandler,
    'lane.resume': laneResumeHandler,
  } satisfies Record<CommandName, Handler>;
}

// shortcut: direct callers without a config still read env at first access; move them to createDefaultHandlers as each app is wired
let cachedEnvHandlers: Record<CommandName, Handler> | undefined;
function envHandlers(): Record<CommandName, Handler> {
  return cachedEnvHandlers ??= createDefaultHandlers({
    secretsKey: process.env.SECRETS_KEY ?? '',
    signupAllowlist: process.env.SIGNUP_ALLOWLIST,
    allowPrivateWebhook: process.env.WEBHOOK_ALLOW_PRIVATE === '1',
  });
}

export const defaultHandlers = new Proxy({} as Record<CommandName, Handler>, {
  get: (_target, name: string) => envHandlers()[name as CommandName],
  has: (_target, name: string) => Object.hasOwn(envHandlers(), name),
  ownKeys: () => Reflect.ownKeys(envHandlers()),
  getOwnPropertyDescriptor: (_target, name) => {
    const descriptor = Object.getOwnPropertyDescriptor(envHandlers(), name);
    return descriptor ? { ...descriptor, configurable: true } : undefined;
  },
});
