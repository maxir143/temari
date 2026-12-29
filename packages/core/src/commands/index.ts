import type { CommandName } from '@temari/contracts';
import type { Handler } from '../pipeline.ts';
import type { SecretKey } from '../secrets.ts';
import { accountCreateHandler } from './account-create.ts';
import { accountFirstContactSetHandler } from './account-first-contact-set.ts';
import { accountHumanReplySetHandler } from './account-human-reply-set.ts';
import { accountLeadRefPolicySetHandler } from './account-lead-ref-policy-set.ts';
import { accountVisitCapacitySetHandler } from './account-visit-capacity-set.ts';
import { apikeyIssueHandler } from './apikey-issue.ts';
import { appointmentBookHandler } from './appointment-book.ts';
import { appointmentCancelHandler } from './appointment-cancel.ts';
import { appointmentOutcomeHandler } from './appointment-outcome.ts';
import { appointmentUpdateHandler } from './appointment-update.ts';
import { callLogHandler } from './call-log.ts';
import { assistantConfigCreateHandler } from './assistant-config-create.ts';
import { assistantScheduleHandler } from './assistant-schedule.ts';
import { assistantConfigOverwriteHandler } from './assistant-config-overwrite.ts';
import { assistantConfigSetActiveHandler } from './assistant-config-set-active.ts';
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
import { inboundLoadHandler } from './inbound-load.ts';
import { inboundReplayHandler } from './inbound-replay.ts';
import { inboundTransformHandler } from './inbound-transform.ts';
import { laneResumeHandler } from './lane-resume.ts';
import { leadOptInHandler } from './lead-opt-in.ts';
import { leadOptOutHandler } from './lead-opt-out.ts';
import { leadOptOutResolveHandler } from './lead-opt-out-resolve.ts';
import { leadContactSaveHandler } from './lead-contact-save.ts';
import { leadInterestSaveHandler } from './lead-interest-save.ts';
import { leadQuestionAnswerHandler } from './lead-question-answer.ts';
import { leadQuestionSaveHandler } from './lead-question-save.ts';
import { leadLogHandler } from './lead-log.ts';
import { leadIngestHandler } from './lead-ingest.ts';
import { leadMergeHandler } from './lead-merge.ts';
import { leadPurgeHandler } from './lead-purge.ts';
import { eventRetryHandler } from './event-retry.ts';
import { leadDiscardHandler } from './lead-discard.ts';
import { leadReopenHandler } from './lead-reopen.ts';
import { leadTrashHandler } from './lead-trash.ts';
import { leadAssistantClaimHandler } from './lead-assistant-claim.ts';
import { leadAssistantReleaseHandler } from './lead-assistant-release.ts';
import { leadAssistantResumeHandler } from './lead-assistant-resume.ts';
import { leadHandoffHandler } from './lead-handoff.ts';
import { leadHandoffCheckHandler } from './lead-handoff-check.ts';
import { leadQualifyHandler } from './lead-qualify.ts';
import { conversationAssistantRepinHandler } from './conversation-assistant-repin.ts';
import { conversationListenSetHandler } from './conversation-listen-set.ts';
import { conversationEnsureHandler } from './conversation-ensure.ts';
import { conversationRememberHandler } from './conversation-remember.ts';
import { conversationTagHandler } from './conversation-tag.ts';
import { conversationUntagHandler } from './conversation-untag.ts';
import { messageDeliveryHandler } from './message-delivery.ts';
import { messageDeleteHandler } from './message-delete.ts';
import { messageEditHandler } from './message-edit.ts';
import { messageReactHandler } from './message-react.ts';
import { metadataSetHandler } from './metadata-set.ts';
import { messageLogHandler } from './message-log.ts';
import { messageMediaDescribeHandler } from './message-media-describe.ts';
import { messageReceiveHandler } from './message-receive.ts';
import { messageReplyHandler } from './message-reply.ts';
import { messageSendEmailHandler } from './message-send-email.ts';
import { messageTypingHandler } from './message-typing.ts';
import { tokenUsageRecordHandler } from './token-usage-record.ts';
import { modelSlotClearHandler } from './model-slot-clear.ts';
import { modelSlotSetHandler } from './model-slot-set.ts';
import { projectUpsertHandler } from './project-upsert.ts';
import { zoneUpsertHandler } from './zone-upsert.ts';
import { zoneDeleteHandler } from './zone-delete.ts';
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
import { calendarDeleteHandler } from './calendar-delete.ts';
import { calendarSetHandler } from './calendar-set.ts';
import { apikeyRevokeHandler } from './apikey-revoke.ts';
import { secretRemoveHandler } from './secret-remove.ts';
import { createSecretRotateHandler } from './secret-rotate.ts';
import { createSecretSetHandler } from './secret-set.ts';
import { createWebhookCreateHandler } from './webhook-create.ts';
import { webhookDeleteHandler } from './webhook-delete.ts';
import { webhookFanoutHandler } from './webhook-fanout.ts';

export type DefaultHandlersConfig = {
  secretsKey: SecretKey;
  allowPrivateWebhook?: boolean;
};

/** One config style for every configured handler. Apps pass this into executeCommand. */
export function createDefaultHandlers(config: DefaultHandlersConfig): Record<CommandName, Handler> {
  return {
    'account.create': accountCreateHandler,
    'account.first_contact_set': accountFirstContactSetHandler,
    'account.human_reply_set': accountHumanReplySetHandler,
    'account.lead_ref_policy_set': accountLeadRefPolicySetHandler,
    'account.visit_capacity_set': accountVisitCapacitySetHandler,
    'secret.set': createSecretSetHandler(config),
    'secret.rotate': createSecretRotateHandler(config),
    'secret.remove': secretRemoveHandler,
    'model_slot.set': modelSlotSetHandler,
    'model_slot.clear': modelSlotClearHandler,
    'property.upsert': propertyUpsertHandler,
    'project.upsert': projectUpsertHandler,
    'zone.upsert': zoneUpsertHandler,
    'zone.delete': zoneDeleteHandler,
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
    'apikey.issue': apikeyIssueHandler,
    'apikey.revoke': apikeyRevokeHandler,
    'availability.set': availabilitySetHandler,
    'calendar.set': calendarSetHandler,
    'calendar.delete': calendarDeleteHandler,
    'call.log': callLogHandler,
    'appointment.book': appointmentBookHandler,
    'appointment.cancel': appointmentCancelHandler,
    'appointment.outcome': appointmentOutcomeHandler,
    'appointment.update': appointmentUpdateHandler,
    'lead.ingest': leadIngestHandler,
    'lead.contact_save': leadContactSaveHandler,
    'lead.interest_save': leadInterestSaveHandler,
    'lead.question_save': leadQuestionSaveHandler,
    'lead.question_answer': leadQuestionAnswerHandler,
    'lead.log': leadLogHandler,
    'lead.merge': leadMergeHandler,
    'lead.purge': leadPurgeHandler,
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
    'lead.discard': leadDiscardHandler,
    'lead.reopen': leadReopenHandler,
    'lead.opt_out': leadOptOutHandler,
    'lead.opt_in': leadOptInHandler,
    'lead.opt_out_resolve': leadOptOutResolveHandler,
    'lead.qualify': leadQualifyHandler,
    'message.receive': messageReceiveHandler,
    'message.log': messageLogHandler,
    'message.media_describe': messageMediaDescribeHandler,
    'message.reply': messageReplyHandler,
    'message.send_email': messageSendEmailHandler,
    'message.typing': messageTypingHandler,
    'message.delivery': messageDeliveryHandler,
    'message.edit': messageEditHandler,
    'message.delete': messageDeleteHandler,
    'message.react': messageReactHandler,
    'conversation.ensure': conversationEnsureHandler,
    'conversation.remember': conversationRememberHandler,
    'conversation.tag': conversationTagHandler,
    'conversation.untag': conversationUntagHandler,
    'conversation.listen_set': conversationListenSetHandler,
    'lead.assistant_claim': leadAssistantClaimHandler,
    'assistant.schedule': assistantScheduleHandler,
    'lead.assistant_release': leadAssistantReleaseHandler,
    'lead.handoff': leadHandoffHandler,
    'lead.handoff_check': leadHandoffCheckHandler,
    'lead.assistant_resume': leadAssistantResumeHandler,
    'token_usage.record': tokenUsageRecordHandler,
    'connection.create': connectionCreateHandler,
    'connection.disable': connectionDisableHandler,
    'inbound.transform': inboundTransformHandler,
    'inbound.load': inboundLoadHandler,
    'inbound.replay': inboundReplayHandler,
    'webhook.create': createWebhookCreateHandler({
      secretsKey: config.secretsKey,
      allowPrivate: config.allowPrivateWebhook ?? false,
    }),
    'webhook.delete': webhookDeleteHandler,
    'webhook.fanout': webhookFanoutHandler,
    'lane.resume': laneResumeHandler,
    'event.retry': eventRetryHandler,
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
