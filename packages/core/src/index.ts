/** Public core surface. Storage tables, transactions and loaders stay private. */
export { createDb, type Db } from './db/client.ts';
export {
  executeCommand,
  hasIdempotencyKey,
  type CommandContext,
  type Handler,
} from './pipeline.ts';
export { createDefaultHandlers, type DefaultHandlersConfig } from './commands/index.ts';
export { executeQuery } from './queries/pipeline.ts';
export { CommandError } from './errors.ts';
export { resolveLeadId, resolveLeadIdForAccount } from './leads/merge.ts';
export { newId } from './ids.ts';
export { decodeSecretsKeys, decryptSecret } from './secrets.ts';
export { loadLeadCalendar, type Calendar } from './calendar.ts';

export {
  apiKeyCanConnect,
  authenticateApiKey,
  COMMAND_ACCESS,
  QUERY_ACCESS,
  resolveAccount,
} from './identity/index.ts';
export { claimBatch, markDone, markFailed } from './outbox.ts';
export {
  loadOutboundDelivery,
  type OutboundDelivery,
} from './conversations/delivery.ts';

export {
  createConnectionCredential,
  readConnectionCredential,
  decodeSecretsKey,
  type SecretKey,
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
  countRecentInboundMessages,
  findNewestMessageWithMedia,
  loadAssistantContext,
  loadAssistantTurn,
  loadEditedMessage,
  loadReplyWatch,
  findMentionedHomes,
  findNamedHomes,
  type MentionedHome,
  type MentionedHomes,
  mainUseOfAccount,
  loadReplyAnchor,
  loadLeadRunState,
  loadLeadInboundTexts,
  loadAppointment,
  lockListeningLead,
  withListeningLead,
  withScheduledAppointment,
  findOpenSlots,
  loadConversationConfig,
  type AssistantContext,
  type AssistantTurn,
  type ReplyWatch,
  type ConversationConfig,
} from './assistant/index.ts';

export { nextSendableAt, nextTeamOpenAt } from './assistant/index.ts';

export {
  checkWebhookUrl,
  isBlockedAddress,
  hasActiveWebhookSubscription,
  loadWebhookSigningSecrets,
  loadWebhookSubscriptionForDelivery,
} from './webhooks/index.ts';
export { loadActiveMcpServers, type ActiveMcpServer } from './mcp-servers/index.ts';
export {
  inScopeHomeIds,
  inventoryScopeIsEmpty,
  inventoryScopeSql,
  loadInventoryScope,
  loadLeadInventoryScope,
  type InventoryScope,
} from './inventory/scope.ts';
export {
  foldPropertyChanges,
  loadPropertyChangeSteps,
  loadPropertyChanges,
  type PropertyChange,
} from './inventory/property.ts';
