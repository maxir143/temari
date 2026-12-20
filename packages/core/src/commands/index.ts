import type { CommandName } from '@temari/contracts';
import { createOtpHasher } from '../identity.ts';
import type { Handler } from '../pipeline.ts';
import type { SecretKey } from '../secrets.ts';
import { accountOtpChannelSetHandler } from './account-otp-channel-set.ts';
import { accountFirstContactSetHandler } from './account-first-contact-set.ts';
import { accountLeadRefPolicySetHandler } from './account-lead-ref-policy-set.ts';
import { apikeyIssueHandler } from './apikey-issue.ts';
import { apikeyExchangeHandler, apikeySetupIssueHandler } from './apikey-setup.ts';
import { appointmentBookHandler } from './appointment-book.ts';
import { appointmentCancelHandler } from './appointment-cancel.ts';
import { appointmentOutcomeHandler } from './appointment-outcome.ts';
import { assistantConfigCreateHandler } from './assistant-config-create.ts';
import { assistantScheduleHandler } from './assistant-schedule.ts';
import { assistantConfigOverwriteHandler } from './assistant-config-overwrite.ts';
import { assistantConfigSetActiveHandler } from './assistant-config-set-active.ts';
import { createAuthOtpRequestHandler } from './auth-otp-request.ts';
import { createAuthOtpVerifyHandler } from './auth-otp-verify.ts';
import { connectionCreateHandler } from './connection-create.ts';
import { connectionDisableHandler } from './connection-disable.ts';
import { csvMappingDeleteHandler, csvMappingSaveHandler } from './csv-mapping.ts';
import {
  csvFileRetagHandler,
  csvFileRetryHandler,
  csvFileSetStrategyHandler,
  csvFileSettleHandler,
  csvFileStartHandler,
  csvFileTestHandler,
  csvFileUploadHandler,
  csvTransformPreviewHandler,
} from './csv-files.ts';
import { inboundAcceptHandler } from './inbound-accept.ts';
import { inboundLoadHandler } from './inbound-load.ts';
import { inboundReplayHandler } from './inbound-replay.ts';
import { inboundTransformHandler } from './inbound-transform.ts';
import { laneResumeHandler } from './lane-resume.ts';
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
import { conversationAssistantRepinHandler } from './conversation-assistant-repin.ts';
import { conversationEnsureHandler } from './conversation-ensure.ts';
import { conversationRememberHandler } from './conversation-remember.ts';
import { messageDeliveryHandler } from './message-delivery.ts';
import { metadataSetHandler } from './metadata-set.ts';
import { messageReceiveHandler } from './message-receive.ts';
import { messageReplyHandler } from './message-reply.ts';
import { modelCallRecordHandler } from './model-call-record.ts';
import { modelSlotClearHandler } from './model-slot-clear.ts';
import { modelSlotSetHandler } from './model-slot-set.ts';
import { projectUpsertHandler } from './project-upsert.ts';
import { propertyUpsertHandler } from './property-upsert.ts';
import { vocabularyResetHandler } from './vocabulary-reset.ts';
import { vocabularySetHandler } from './vocabulary-set.ts';
import { knowledgeDeleteHandler, knowledgeUpsertHandler } from './knowledge.ts';
import {
  createMcpServerCreateHandler,
  createMcpServerUpdateHandler,
  mcpServerDeleteHandler,
} from './mcp-server.ts';
import { availabilitySetHandler } from './availability-set.ts';
import { apikeyRevokeHandler } from './apikey-revoke.ts';
import { setupStartHandler } from './setup-start.ts';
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
  allowPrivateWebhook?: boolean;
};

/** One config style for every configured handler. Apps pass this into executeCommand. */
export function createDefaultHandlers(config: DefaultHandlersConfig): Record<CommandName, Handler> {
  const otpHash = createOtpHasher(config.secretsKey);
  return {
    'account.otp_channel_set': accountOtpChannelSetHandler,
    'account.first_contact_set': accountFirstContactSetHandler,
    'account.lead_ref_policy_set': accountLeadRefPolicySetHandler,
    'secret.set': createSecretSetHandler(config),
    'secret.rotate': createSecretRotateHandler(config),
    'secret.remove': secretRemoveHandler,
    'model_slot.set': modelSlotSetHandler,
    'model_slot.clear': modelSlotClearHandler,
    'property.upsert': propertyUpsertHandler,
    'project.upsert': projectUpsertHandler,
    'vocabulary.set': vocabularySetHandler,
    'vocabulary.reset': vocabularyResetHandler,
    'knowledge.upsert': knowledgeUpsertHandler,
    'knowledge.delete': knowledgeDeleteHandler,
    'mcp_server.create': createMcpServerCreateHandler({
      secretsKey: config.secretsKey,
      allowPrivate: config.allowPrivateWebhook ?? false,
    }),
    'mcp_server.update': createMcpServerUpdateHandler({
      secretsKey: config.secretsKey,
      allowPrivate: config.allowPrivateWebhook ?? false,
    }),
    'mcp_server.delete': mcpServerDeleteHandler,
    'auth.otp_request': createAuthOtpRequestHandler({ ...config, otpHash }),
    'auth.otp_verify': createAuthOtpVerifyHandler({ ...config, otpHash }),
    'auth.logout': authLogoutHandler,
    'apikey.issue': apikeyIssueHandler,
    'apikey.revoke': apikeyRevokeHandler,
    'apikey.setup_issue': apikeySetupIssueHandler,
    'apikey.exchange': apikeyExchangeHandler,
    'setup.start': setupStartHandler,
    'availability.set': availabilitySetHandler,
    'appointment.book': appointmentBookHandler,
    'appointment.cancel': appointmentCancelHandler,
    'appointment.outcome': appointmentOutcomeHandler,
    'lead.ingest': leadIngestHandler,
    'csv_mapping.save': csvMappingSaveHandler,
    'csv_mapping.delete': csvMappingDeleteHandler,
    'csv_file.upload': csvFileUploadHandler,
    'csv_file.retag': csvFileRetagHandler,
    'csv_file.test': csvFileTestHandler,
    'csv_file.start': csvFileStartHandler,
    'csv_file.set_strategy': csvFileSetStrategyHandler,
    'csv_file.retry': csvFileRetryHandler,
    'csv.transform_preview': csvTransformPreviewHandler,
    'csv_file.settle': csvFileSettleHandler,
    'lead.trash': leadTrashHandler,
    'lead.reopen': leadReopenHandler,
    'lead.opt_out': leadOptOutHandler,
    'lead.opt_in': leadOptInHandler,
    'lead.opt_out_resolve': leadOptOutResolveHandler,
    'lead.qualify': leadQualifyHandler,
    'message.receive': messageReceiveHandler,
    'message.reply': messageReplyHandler,
    'message.delivery': messageDeliveryHandler,
    'conversation.ensure': conversationEnsureHandler,
    'conversation.remember': conversationRememberHandler,
    'lead.assistant_claim': leadAssistantClaimHandler,
    'assistant.schedule': assistantScheduleHandler,
    'lead.assistant_release': leadAssistantReleaseHandler,
    'lead.handoff': leadHandoffHandler,
    'lead.assistant_resume': leadAssistantResumeHandler,
    'model_call.record': modelCallRecordHandler,
    'connection.create': connectionCreateHandler,
    'connection.disable': connectionDisableHandler,
    'inbound.accept': inboundAcceptHandler,
    'inbound.transform': inboundTransformHandler,
    'inbound.load': inboundLoadHandler,
    'inbound.replay': inboundReplayHandler,
    'waitlist.join': waitlistJoinHandler,
    'webhook.create': createWebhookCreateHandler({
      secretsKey: config.secretsKey,
      allowPrivate: config.allowPrivateWebhook ?? false,
    }),
    'webhook.delete': webhookDeleteHandler,
    'webhook.fanout': webhookFanoutHandler,
    'lane.resume': laneResumeHandler,
    'assistant_config.create': assistantConfigCreateHandler,
    'assistant_config.overwrite': assistantConfigOverwriteHandler,
    'assistant_config.set_active': assistantConfigSetActiveHandler,
    'conversation.assistant_repin': conversationAssistantRepinHandler,
    'metadata.set': metadataSetHandler,
  } satisfies Record<CommandName, Handler>;
}

// shortcut: direct callers without a config still read env at first access; move them to createDefaultHandlers as each app is wired
let cachedEnvHandlers: Record<CommandName, Handler> | undefined;
function envHandlers(): Record<CommandName, Handler> {
  return cachedEnvHandlers ??= createDefaultHandlers({
    secretsKey: process.env.SECRETS_KEY ?? '',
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
