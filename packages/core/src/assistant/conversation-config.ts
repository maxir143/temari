import type { AssistantKnobs } from '@temari/contracts';
import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { columnsToKnobs, type KnobColumns } from './knobs.ts';
import type { Db } from '../db/client.ts';
import { assistantConfigs, conversations } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

export type ConversationConfig = {
  /** The pinned version, or null when the conversation runs the built-in defaults. */
  configId: string | null;
  version: number | null;
  knobs: AssistantKnobs;
  /** Cutover mark from a repin or an overwrite; null reads the full history. */
  contextFrom: Date | null;
};

/** Loads the conversation's pinned config; a null pin runs DEFAULT_ASSISTANT_KNOBS. */
export async function loadConversationConfig(
  db: Db,
  accountId: string,
  leadId: string,
): Promise<ConversationConfig> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({
        configId: conversations.assistantConfigId,
        contextFrom: conversations.contextFrom,
        version: assistantConfigs.version,
        goal: assistantConfigs.goal,
        tone: assistantConfigs.tone,
        requiredFields: assistantConfigs.requiredFields,
        handoffOn: assistantConfigs.handoffOn,
        pace: assistantConfigs.pace,
        scheduling: assistantConfigs.scheduling,
        offers: assistantConfigs.offers,
        followUp: assistantConfigs.followUp,
        handoffMessageMode: assistantConfigs.handoffMessageMode,
        handoffMessage: assistantConfigs.handoffMessage,
        opener: assistantConfigs.opener,
        offerScope: assistantConfigs.offerScope,
        afterHandoff: assistantConfigs.afterHandoff,
        agentName: assistantConfigs.agentName,
        presentation: assistantConfigs.presentation,
        followUpCustom: assistantConfigs.followUpCustom,
        paceCustom: assistantConfigs.paceCustom,
        noticeMinutes: assistantConfigs.noticeMinutes,
        quietHours: assistantConfigs.quietHours,
        language: assistantConfigs.language,
        timezone: assistantConfigs.timezone,
        country: assistantConfigs.country,
        calendar: assistantConfigs.calendar,
        meetingModes: assistantConfigs.meetingModes,
        inventoryTags: assistantConfigs.inventoryTags,
        hostServers: assistantConfigs.hostServers,
      })
      .from(conversations)
      .leftJoin(assistantConfigs, eq(conversations.assistantConfigId, assistantConfigs.id))
      .where(and(
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
      ))
      .limit(1);
    if (!row) throw new Error('conversation not found');

    const pinned = row.configId !== null && row.version !== null;
    return {
      configId: row.configId,
      version: row.version,
      knobs: pinned ? columnsToKnobs(row as KnobColumns) : DEFAULT_ASSISTANT_KNOBS,
      contextFrom: row.contextFrom,
    };
  });
}
