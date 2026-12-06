/** Public core surface. Storage tables, transactions and loaders stay private. */
export { createDb, type Db } from './db/client.ts';
export { executeCommand, type CommandContext, type Handler } from './pipeline.ts';
export { createDefaultHandlers, type DefaultHandlersConfig } from './commands/index.ts';
export { executeQuery } from './queries/pipeline.ts';
export { loadAlertRecipients } from './queries/alert-recipients.ts';
export { CommandError } from './errors.ts';
export { newId } from './ids.ts';

export {
  apiKeyCanConnect,
  authenticateApiKey,
  consumeOAuthNonce,
  COMMAND_ACCESS,
} from './identity/index.ts';
export { claimBatch, markDone, markFailed } from './outbox.ts';
export { isSimulatedAddress } from './conversations/simulated.ts';

export {
  findConnectionByRef,
  verifyConnectionSecret,
  loadConnectionCredentials,
  isConnectionInactive,
  loadConnectionForSource,
  createConnectionCredential,
  readConnectionCredential,
  decodeSecretsKey,
  type SecretKey,
  type SourceConnection,
  type MailboxConnection,
} from './connections/index.ts';

export {
  quarantineInbound,
  findMessageForStatusCallback,
  findLeadIdByEmail,
  loadInboundRecord,
  loadLastInboundMeta,
  loadOutboundMessage,
} from './inbound/index.ts';

export {
  loadModelSlot,
  countRecentAssistantReplies,
  findAssistantChannels,
  loadAssistantContext,
  findOpenSlots,
} from './assistant/index.ts';

export {
  checkWebhookUrl,
  isBlockedAddress,
  hasActiveWebhookSubscription,
  loadWebhookSubscriptionForDelivery,
} from './webhooks/index.ts';
