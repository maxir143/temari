/** Public core surface. Storage tables, transactions and loaders stay private. */
export { createDb, type Db } from './db/client.ts';
export { executeCommand, type CommandContext, type Handler } from './pipeline.ts';
export { createDefaultHandlers, type DefaultHandlersConfig } from './commands/index.ts';
export { executeQuery } from './queries/pipeline.ts';
export { loadAlertRecipients } from './queries/alert-recipients.ts';
export { CommandError } from './errors.ts';
export { newId } from './ids.ts';
export { decryptSecret } from './secrets.ts';

export {
  apiKeyCanConnect,
  authenticateApiKey,
  consumeOAuthNonce,
  COMMAND_ACCESS,
  QUERY_ACCESS,
} from './identity/index.ts';
export { claimBatch, markDone, markFailed } from './outbox.ts';
export {
  claimOutboundDelivery,
  loadOutboundDelivery,
  releaseOutboundClaim,
  type OutboundDelivery,
} from './conversations/delivery.ts';

export {
  findConnectionByRef,
  verifyConnectionSecret,
  isConnectionInactive,
  loadConnectionForSource,
  createConnectionCredential,
  readConnectionCredential,
  decodeSecretsKey,
  type SecretKey,
  type SourceConnection,
} from './connections/index.ts';

export {
  quarantineInbound,
  loadInboundRecord,
} from './inbound/index.ts';

export {
  loadCsvFileWork,
  csvRowPayload,
  CSV_LOAD_BATCH,
  type CsvFileWork,
} from './ingestion/csv-files.ts';
export { applyMapping } from './ingestion/transforms.ts';

export {
  loadModelSlot,
  countRecentAssistantReplies,
  countScheduledVisitsByUser,
  loadAssistantContext,
  loadAssistantTurn,
  loadAppointment,
  withScheduledAppointment,
  findOpenSlots,
  loadConversationConfig,
  type AssistantContext,
  type AssistantTurn,
  type ConversationConfig,
} from './assistant/index.ts';

export { nextSendableAt } from './assistant/index.ts';

export {
  checkWebhookUrl,
  isBlockedAddress,
  hasActiveWebhookSubscription,
  loadWebhookSubscriptionForDelivery,
} from './webhooks/index.ts';
export { loadActiveMcpServers, type ActiveMcpServer } from './mcp-servers/index.ts';
