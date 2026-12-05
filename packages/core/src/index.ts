export { createDb, type Db } from './db/client.ts';
export {
  accounts,
  connections,
  conversations,
  inboundRecords,
  messages,
  outbox,
  webhookSubscriptions,
} from './db/schema.ts';
export * as schema from './db/schema.ts';
export { executeCommand, type CommandContext, type EmittedEvent, type Handler } from './pipeline.ts';
export { executeQuery, type QueryContext, type QueryHandler } from './queries/pipeline.ts';
export { withAccount, withSystem, type Tx } from './db/scope.ts';
export { CommandError, type CommandErrorCode } from './errors.ts';
export {
  apiKeyCanConnect,
  authenticateApiKey,
  authorize,
  consumeOAuthNonce,
  sha256Hex,
  COMMAND_ACCESS,
  QUERY_ACCESS,
  type CommandAccess,
  ROLE_SCOPES,
  type AuthenticatedApiKey,
  type Role,
  type Scope,
} from './identity.ts';
export { claimBatch, markDone, markFailed, type ClaimedEvent } from './outbox.ts';
export { newId } from './ids.ts';
export { findConnectionByRef, verifyConnectionSecret } from './commands/connection-create.ts';
export { createWebhookCreateHandler } from './commands/webhook-create.ts';
export { webhookFanoutHandler } from './commands/webhook-fanout.ts';
export { checkWebhookUrl, isBlockedAddress } from './webhooks/url.ts';
export { hasActiveWebhookSubscription } from './webhooks/active.ts';
export {
  loadWebhookSubscriptionForDelivery,
  type WebhookDeliverySubscription,
} from './webhooks/delivery.ts';
export { loadConnectionCredentials } from './commands/connection-link-meta-page.ts';
export {
  connectionConnectTwilioHandler,
  createConnectionConnectTwilioHandler,
} from './commands/connection-connect-twilio.ts';
export {
  loadConnectionForSource,
  type MailboxConnection,
  type SourceConnection,
} from './ingestion/connection.ts';
export {
  findLeadIdByEmail,
  findMessageByProviderId,
  loadInboundRecord,
  loadLastInboundMeta,
  loadOutboundMessage,
  type InboundRecord,
  type OutboundMessage,
} from './ingestion/records.ts';
export {
  loadAccountSecret,
  loadLabelledSecret,
  loadModelSlot,
  type ResolvedModelSlot,
} from './assistant/secrets.ts';
export {
  findAssistantChannels,
  loadAssistantContext,
  type AssistantChannel,
  type AssistantChannels,
  type AssistantContext,
  type AssistantContact,
  type AssistantConversation,
  type AssistantMessage,
} from './assistant/context.ts';
export { findOpenSlots, localTime, type OpenSlot } from './assistant/slots.ts';
export { canSend, detectOptOutIntent, inWindow } from './conversations/policy.ts';
export {
  decryptSecret,
  decodeSecretsKey,
  encryptSecret,
  type SecretKey,
} from './secrets.ts';
