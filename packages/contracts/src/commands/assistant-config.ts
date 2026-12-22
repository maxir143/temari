import { z } from 'zod';
import { checkTemplateVars, PRESENTATION_VARS } from '../template.ts';

/** Playbook slug naming a set of assistant config versions. */
export const PlaybookName = z.string().regex(/^[a-z0-9_]{1,40}$/);
export type PlaybookName = z.infer<typeof PlaybookName>;

export const AssistantGoal = z.enum(['book_visit', 'qualify_only', 'qualify_then_handoff']);
export type AssistantGoal = z.infer<typeof AssistantGoal>;

export const AssistantTone = z.enum(['warm', 'neutral', 'formal']);
export type AssistantTone = z.infer<typeof AssistantTone>;

export const RequiredField = z.enum(['budget', 'zone', 'timing', 'property_type', 'operation']);
export type RequiredField = z.infer<typeof RequiredField>;

export const HandoffTrigger = z.enum(['price_negotiation', 'financing', 'complaint', 'legal']);
export type HandoffTrigger = z.infer<typeof HandoffTrigger>;

export const PacePreset = z.enum(['compact', 'standard', 'extended']);
export type PacePreset = z.infer<typeof PacePreset>;

export const HandoffMessageMode = z.enum(['off', 'budget', 'always']);
export type HandoffMessageMode = z.infer<typeof HandoffMessageMode>;

export const SchedulingPreset = z.enum(['same_day', 'next_day', 'planned']);
export type SchedulingPreset = z.infer<typeof SchedulingPreset>;

export const OffersMode = z.enum(['one', 'three', 'five', 'full_day']);
export type OffersMode = z.infer<typeof OffersMode>;

export const FollowUpPreset = z.enum(['off', 'gentle', 'standard']);
export type FollowUpPreset = z.infer<typeof FollowUpPreset>;

export const Opener = z.enum(['assistant', 'lead']);
export type Opener = z.infer<typeof Opener>;

export const OfferScope = z.enum(['inventory', 'listing']);
export type OfferScope = z.infer<typeof OfferScope>;

export const AfterHandoff = z.enum(['listen', 'off']);
export type AfterHandoff = z.infer<typeof AfterHandoff>;

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

function minutesOf(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return hours! * 60 + minutes!;
}

const FollowUpCustom = z.object({
  steps_hours: z.array(z.int().min(1).max(720)).min(1).max(5)
    .refine((steps) => steps.every((step, index) => index === 0 || step > steps[index - 1]!), {
      message: 'steps_hours must be strictly increasing',
    }),
  handoff_after_hours: z.int().min(1).max(1440).nullable(),
}).superRefine((value, ctx) => {
  const last = value.steps_hours.at(-1)!;
  if (value.handoff_after_hours !== null && value.handoff_after_hours <= last) {
    ctx.addIssue({
      code: 'custom',
      message: 'handoff_after_hours must be greater than the last step',
      path: ['handoff_after_hours'],
    });
  }
});

const PaceCustom = z.object({
  replies_24h: z.int().min(1).max(100),
  context_messages: z.int().min(4).max(100),
  max_steps: z.int().min(2).max(12),
});

const QuietHours = z.object({
  start: z.string().regex(TIME_OF_DAY, 'start must be HH:MM'),
  end: z.string().regex(TIME_OF_DAY, 'end must be HH:MM'),
}).superRefine((value, ctx) => {
  if (!TIME_OF_DAY.test(value.start) || !TIME_OF_DAY.test(value.end)) return;
  const start = minutesOf(value.start);
  const end = minutesOf(value.end);
  if (end < 9 * 60) {
    ctx.addIssue({
      code: 'custom',
      message: 'end must be 09:00 or later; quiet hours can only be stricter than the default',
      path: ['end'],
    });
  }
  if (start > 21 * 60) {
    ctx.addIssue({
      code: 'custom',
      message: 'start must be 21:00 or earlier; quiet hours can only be stricter than the default',
      path: ['start'],
    });
  }
  if (start - end < 60) {
    ctx.addIssue({
      code: 'custom',
      message: 'end must be at least 60 minutes before start',
      path: ['end'],
    });
  }
});

/** Field schemas shared by the full knob set and the overwrite patch. */
const knobFields = {
  goal: AssistantGoal,
  tone: AssistantTone.nullable(),
  required_fields: z.array(RequiredField).min(1)
    .refine((fields) => new Set(fields).size === fields.length, { message: 'required_fields must be unique' }),
  handoff_on: z.array(HandoffTrigger)
    .refine((triggers) => new Set(triggers).size === triggers.length, { message: 'handoff_on must be unique' }),
  pace: PacePreset,
  scheduling: SchedulingPreset,
  offers: OffersMode,
  follow_up: FollowUpPreset,
  handoff_message_mode: HandoffMessageMode,
  handoff_message: z.string().trim().min(1).max(500).nullable().superRefine(checkTemplateVars),
  opener: Opener,
  offer_scope: OfferScope,
  after_handoff: AfterHandoff,
  agent_name: z.string().trim().min(1).max(60).nullable(),
  presentation: z.string().trim().min(1).max(200).nullable().superRefine((value, ctx) => {
    checkTemplateVars(value, ctx, PRESENTATION_VARS);
  }),
  follow_up_custom: FollowUpCustom.nullable().describe(
    'Overrides follow_up with custom steps_hours (hours of silence since the last message, 1 to 5 strictly increasing steps) and handoff_after_hours (later than the last step, or null for no handoff); also wins over `off`, and null returns to the preset.',
  ),
  pace_custom: PaceCustom.nullable().describe(
    'Overrides pace with custom replies_24h, context_messages and max_steps; null returns to the preset.',
  ),
  notice_minutes: z.int().min(0).max(43200).nullable().describe(
    'Overrides scheduling with a custom booking notice in minutes; null returns to the preset.',
  ),
  quiet_hours: QuietHours.nullable().describe(
    'Overrides the default quiet hours as HH:MM in the account timezone; sends are allowed from `end` to `start`, `end` is 09:00 or later, `start` is 21:00 or earlier, and at least 60 minutes separate them. Null returns to the default.',
  ),
};

/** The closed knob set. `tone: null` means "from the account country": MX warm, ES neutral. */
export const AssistantKnobs = z.object({
  goal: knobFields.goal.default('book_visit'),
  tone: knobFields.tone.default(null),
  required_fields: knobFields.required_fields.default(['budget', 'zone', 'timing', 'property_type']),
  handoff_on: knobFields.handoff_on.default([]),
  pace: knobFields.pace.default('standard'),
  scheduling: knobFields.scheduling.default('same_day'),
  offers: knobFields.offers.default('three'),
  follow_up: knobFields.follow_up.default('standard'),
  handoff_message_mode: knobFields.handoff_message_mode.default('off'),
  handoff_message: knobFields.handoff_message.default(null),
  opener: knobFields.opener.default('assistant'),
  offer_scope: knobFields.offer_scope.default('inventory'),
  after_handoff: knobFields.after_handoff.default('listen'),
  agent_name: knobFields.agent_name.default(null),
  presentation: knobFields.presentation.default(null),
  follow_up_custom: knobFields.follow_up_custom.default(null),
  pace_custom: knobFields.pace_custom.default(null),
  notice_minutes: knobFields.notice_minutes.default(null),
  quiet_hours: knobFields.quiet_hours.default(null),
}).superRefine((knobs, ctx) => {
  if (knobs.handoff_message_mode !== 'off' && knobs.handoff_message === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'handoff_message is required when handoff_message_mode is not off',
      path: ['handoff_message'],
    });
  }
});
export type AssistantKnobs = z.infer<typeof AssistantKnobs>;

/** Every field optional, no defaults: an omitted field means "keep the stored value". */
export const AssistantKnobsPatch = z.object(knobFields).partial().refine(
  // An empty patch still cuts conversations over to now(), silently dropping context.
  (patch) => Object.values(patch).some((value) => value !== undefined),
  { message: 'knobs must define at least one field' },
);
export type AssistantKnobsPatch = z.infer<typeof AssistantKnobsPatch>;

export const DEFAULT_ASSISTANT_KNOBS: AssistantKnobs = AssistantKnobs.parse({});

/** Ready-made profiles the panel offers; a profile applies only goal, opener and offer_scope. `default` is not a template. */
export const PLAYBOOK_TEMPLATES: Record<'webchat_profile' | 'property_visit' | 'property_info', AssistantKnobs> = {
  webchat_profile: { ...DEFAULT_ASSISTANT_KNOBS, goal: 'qualify_only', opener: 'lead', offer_scope: 'inventory' },
  property_visit: { ...DEFAULT_ASSISTANT_KNOBS, goal: 'book_visit', opener: 'assistant', offer_scope: 'listing', scheduling: 'same_day' },
  property_info: { ...DEFAULT_ASSISTANT_KNOBS, goal: 'qualify_then_handoff', opener: 'lead', offer_scope: 'listing' },
};

/** Every day, local to the account timezone: proactive sends stay inside [start, end). */
export const QUIET_HOURS = { start: '21:00', end: '09:00' } as const;

/**
 * Preset values are ceilings the worker reads; a panel shows the name, never the
 * numbers, so one change updates every consumer.
 */
export const PACE_PRESETS = {
  compact: { replies_24h: 10, context_messages: 12, max_steps: 4 },
  standard: { replies_24h: 20, context_messages: 20, max_steps: 6 },
  extended: { replies_24h: 40, context_messages: 40, max_steps: 8 },
} as const satisfies Record<PacePreset, { replies_24h: number; context_messages: number; max_steps: number }>;

export const FOLLOW_UP_PRESETS = {
  off: { steps_hours: [], handoff_after_hours: null },
  gentle: { steps_hours: [48, 168], handoff_after_hours: 240 },
  standard: { steps_hours: [24, 72, 168], handoff_after_hours: 240 },
} as const satisfies Record<FollowUpPreset, { steps_hours: readonly number[]; handoff_after_hours: number | null }>;

export const SCHEDULING_PRESETS = {
  same_day: { notice_minutes: 120 },
  next_day: { notice_minutes: 1440 },
  planned: { notice_minutes: 4320 },
} as const satisfies Record<SchedulingPreset, { notice_minutes: number }>;

export function resolveFollowUp(knobs: AssistantKnobs): {
  steps_hours: readonly number[];
  handoff_after_hours: number | null;
} {
  return knobs.follow_up_custom ?? FOLLOW_UP_PRESETS[knobs.follow_up];
}

export function resolvePace(knobs: AssistantKnobs): {
  replies_24h: number;
  context_messages: number;
  max_steps: number;
} {
  return knobs.pace_custom ?? PACE_PRESETS[knobs.pace];
}

export function resolveNoticeMinutes(knobs: AssistantKnobs): number {
  return knobs.notice_minutes ?? SCHEDULING_PRESETS[knobs.scheduling].notice_minutes;
}

export function resolveQuietHours(knobs: AssistantKnobs): {
  start: string;
  end: string;
} {
  return knobs.quiet_hours ?? QUIET_HOURS;
}

export const OFFERS_MODES = {
  one: { kind: 'slots', count: 1 },
  three: { kind: 'slots', count: 3 },
  five: { kind: 'ranges', count: 5 },
  full_day: { kind: 'ranges_one_day', ceiling: 24 },
} as const;

export const assistantConfigCreate = {
  name: 'assistant_config.create',
  description: 'Call to save a new assistant config version when changing its knobs. `replace` deactivates the other active versions of the same playbook; `add` joins the playbook\'s active set.',
  input: z.object({
    playbook: PlaybookName.default('default'),
    knobs: AssistantKnobs.optional().default(DEFAULT_ASSISTANT_KNOBS),
    activation: z.enum(['replace', 'add']).default('replace'),
  }),
  output: z.object({
    config_id: z.uuid(),
    version: z.int().min(1),
  }),
} as const;

export const assistantConfigOverwrite = {
  name: 'assistant_config.overwrite',
  description: 'Call to change knobs on one existing config version in place. Omitted knobs keep stored values, and conversations pinned to it cut over to now, reading only later messages plus session memory.',
  input: z.object({
    config_id: z.uuid(),
    knobs: AssistantKnobsPatch.describe(
      'Patch, not a reset: an omitted field keeps the value already stored on the version. '
        + 'Send every field explicitly to replace the whole knob set.',
    ),
  }),
  output: z.object({
    config_id: z.uuid(),
    version: z.int().min(1),
  }),
} as const;

/** Manual re-pin of one conversation to any version of the account (active or not). */
export const conversationAssistantRepin = {
  name: 'conversation.assistant_repin',
  description: 'Call to pin one conversation to any config version of the account, active or not. The pin is set manually and cuts the conversation over to now.',
  input: z.object({
    conversation_id: z.uuid(),
    config_id: z.uuid(),
  }),
  output: z.object({
    conversation_id: z.uuid(),
    config_id: z.uuid(),
  }),
} as const;

export const assistantConfigSetActive = {
  name: 'assistant_config.set_active',
  description: 'Call to choose which config versions of one playbook serve new conversations. Every id must share a playbook; the ids replace that playbook\'s active set, split evenly round-robin; existing pins are untouched.',
  input: z.object({
    config_ids: z.array(z.uuid()).min(1),
  }),
  output: z.object({
    config_ids: z.array(z.uuid()).min(1),
  }),
} as const;
