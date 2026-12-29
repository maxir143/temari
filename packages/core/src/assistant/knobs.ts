import type { AssistantKnobs } from '@temari/contracts';

/**
 * The knob ↔ `assistant_configs` column mapping, the single place it exists.
 * Used by create (insert), overwrite (update), list and the conversation read.
 */
export type KnobColumns = {
  goal: string;
  tone: string | null;
  requiredFields: string[];
  handoffOn: string[];
  pace: string;
  scheduling: string;
  offers: string;
  followUp: string;
  handoffMessageMode: string;
  handoffMessage: string | null;
  opener: string;
  offerScope: string;
  afterHandoff: string;
  agentName: string | null;
  presentation: string | null;
  followUpCustom: AssistantKnobs['follow_up_custom'];
  paceCustom: AssistantKnobs['pace_custom'];
  noticeMinutes: number | null;
  quietHours: AssistantKnobs['quiet_hours'];
  language: string | null;
  timezone: string | null;
  country: string | null;
  calendar: string | null;
  meetingModes: string[];
  inventoryTags: string[];
  hostServers: string[] | null;
};

export function knobsToColumns(knobs: AssistantKnobs): KnobColumns {
  return {
    goal: knobs.goal,
    tone: knobs.tone,
    requiredFields: knobs.required_fields,
    handoffOn: knobs.handoff_on,
    pace: knobs.pace,
    scheduling: knobs.scheduling,
    offers: knobs.offers,
    followUp: knobs.follow_up,
    handoffMessageMode: knobs.handoff_message_mode,
    handoffMessage: knobs.handoff_message,
    opener: knobs.opener,
    offerScope: knobs.offer_scope,
    afterHandoff: knobs.after_handoff,
    agentName: knobs.agent_name,
    presentation: knobs.presentation,
    followUpCustom: knobs.follow_up_custom,
    paceCustom: knobs.pace_custom,
    noticeMinutes: knobs.notice_minutes,
    quietHours: knobs.quiet_hours,
    language: knobs.language,
    timezone: knobs.timezone,
    country: knobs.country,
    calendar: knobs.calendar,
    meetingModes: knobs.meeting_modes,
    inventoryTags: knobs.inventory_tags,
    hostServers: knobs.host_servers,
  };
}

/** Casts are safe: DB check constraints enforce the enums. */
export function columnsToKnobs(row: KnobColumns): AssistantKnobs {
  return {
    goal: row.goal as AssistantKnobs['goal'],
    tone: row.tone as AssistantKnobs['tone'],
    required_fields: row.requiredFields as AssistantKnobs['required_fields'],
    handoff_on: row.handoffOn as AssistantKnobs['handoff_on'],
    pace: row.pace as AssistantKnobs['pace'],
    scheduling: row.scheduling as AssistantKnobs['scheduling'],
    offers: row.offers as AssistantKnobs['offers'],
    follow_up: row.followUp as AssistantKnobs['follow_up'],
    handoff_message_mode: row.handoffMessageMode as AssistantKnobs['handoff_message_mode'],
    handoff_message: row.handoffMessage as AssistantKnobs['handoff_message'],
    opener: row.opener as AssistantKnobs['opener'],
    offer_scope: row.offerScope as AssistantKnobs['offer_scope'],
    after_handoff: row.afterHandoff as AssistantKnobs['after_handoff'],
    agent_name: row.agentName,
    presentation: row.presentation,
    follow_up_custom: row.followUpCustom,
    pace_custom: row.paceCustom,
    notice_minutes: row.noticeMinutes,
    quiet_hours: row.quietHours,
    language: row.language as AssistantKnobs['language'],
    timezone: row.timezone,
    country: row.country as AssistantKnobs['country'],
    calendar: row.calendar,
    meeting_modes: row.meetingModes as AssistantKnobs['meeting_modes'],
    inventory_tags: row.inventoryTags,
    host_servers: row.hostServers,
  };
}
