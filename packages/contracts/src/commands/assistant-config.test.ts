import { describe, expect, it } from 'vitest';
import {
  AssistantKnobs,
  AssistantKnobsPatch,
  DEFAULT_ASSISTANT_KNOBS,
  FOLLOW_UP_PRESETS,
  PACE_PRESETS,
  SCHEDULING_PRESETS,
  resolveFollowUp,
  resolveNoticeMinutes,
  resolvePace,
  resolveQuietHours,
} from './assistant-config.ts';

describe('assistant config knobs', () => {
  it('defaults pace to standard, opener to assistant, listening after handoff and the handoff message to off with no text', () => {
    expect(DEFAULT_ASSISTANT_KNOBS).toMatchObject({
      pace: 'standard',
      opener: 'assistant',
      after_handoff: 'listen',
      handoff_message_mode: 'off',
      handoff_message: null,
      offer_scope: 'inventory',
    });
  });

  it('accepts only listen or off as after_handoff', () => {
    expect(AssistantKnobs.parse({ after_handoff: 'off' }).after_handoff).toBe('off');
    expect(AssistantKnobs.parse({ after_handoff: 'listen' }).after_handoff).toBe('listen');
    expect(AssistantKnobs.safeParse({ after_handoff: 'always' }).success).toBe(false);
  });

  it('accepts complaint and legal as handoff triggers', () => {
    expect(AssistantKnobs.parse({ handoff_on: ['complaint', 'legal'] }).handoff_on)
      .toEqual(['complaint', 'legal']);
    expect(AssistantKnobs.safeParse({ handoff_on: ['complaint', 'complaint'] }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ handoff_on: ['other'] }).success).toBe(false);
  });

  it('accepts only assistant or lead as opener', () => {
    expect(AssistantKnobs.parse({ opener: 'lead' }).opener).toBe('lead');
    expect(AssistantKnobs.safeParse({ opener: 'customer' }).success).toBe(false);
  });

  it('scopes offers to the inventory by default or to the listing', () => {
    expect(AssistantKnobs.parse({}).offer_scope).toBe('inventory');
    expect(AssistantKnobs.parse({ offer_scope: 'listing' }).offer_scope).toBe('listing');
    expect(AssistantKnobs.safeParse({ offer_scope: 'both' }).success).toBe(false);
  });

  it('sizes the pace presets at 10, 20 and 40 replies per 24h', () => {
    expect(PACE_PRESETS.compact.replies_24h).toBe(10);
    expect(PACE_PRESETS.standard.replies_24h).toBe(20);
    expect(PACE_PRESETS.extended.replies_24h).toBe(40);
    expect(PACE_PRESETS.compact).toMatchObject({ context_messages: 12, max_steps: 4 });
    expect(PACE_PRESETS.standard).toMatchObject({ context_messages: 20, max_steps: 6 });
    expect(PACE_PRESETS.extended).toMatchObject({ context_messages: 40, max_steps: 8 });
  });

  it('requires a handoff message when the mode is budget or always', () => {
    for (const mode of ['budget', 'always'] as const) {
      expect(AssistantKnobs.safeParse({
        handoff_message_mode: mode,
        handoff_message: null,
      }).success).toBe(false);
      expect(AssistantKnobs.safeParse({ handoff_message_mode: mode }).success).toBe(false);
      expect(AssistantKnobs.safeParse({
        handoff_message_mode: mode,
        handoff_message: 'Una persona te contactará.',
      }).success).toBe(true);
    }
    expect(AssistantKnobs.safeParse({
      handoff_message_mode: 'off',
      handoff_message: null,
    }).success).toBe(true);
  });

  it('rejects unknown template variables in presentation and handoff message', () => {
    expect(AssistantKnobs.safeParse({ presentation: 'Hola {{foo}}' }).success).toBe(false);
    expect(AssistantKnobs.safeParse({
      handoff_message_mode: 'always',
      handoff_message: 'Hola {{agent.name}} {{foo}}',
    }).success).toBe(false);
    expect(AssistantKnobs.safeParse({
      presentation: '{{agent.name}}, asistente de {{account.name}}',
      handoff_message_mode: 'always',
      handoff_message: 'Te atiende {{account.name}}',
    }).success).toBe(true);
    expect(AssistantKnobsPatch.safeParse({ presentation: 'Hola {{foo}}' }).success).toBe(false);
    expect(AssistantKnobsPatch.safeParse({ handoff_message: 'Hola {{foo}}' }).success).toBe(false);
  });

  it('rejects lead.name in presentation but accepts it in handoff_message', () => {
    const knobs = AssistantKnobs.safeParse({ presentation: 'Hola {{lead.name}}' });
    expect(knobs.success).toBe(false);
    expect(knobs.error?.issues[0]?.message).toBe('unknown template variable: lead.name');
    const patch = AssistantKnobsPatch.safeParse({ presentation: 'Hola {{lead.name}}' });
    expect(patch.success).toBe(false);
    expect(patch.error?.issues[0]?.message).toBe('unknown template variable: lead.name');
    expect(AssistantKnobs.safeParse({
      handoff_message_mode: 'always',
      handoff_message: 'Te atiende {{lead.name}}',
    }).success).toBe(true);
    expect(AssistantKnobsPatch.safeParse({ handoff_message: 'Te atiende {{lead.name}}' }).success).toBe(true);
  });

  it('defaults agent name and presentation to null and bounds them', () => {
    expect(DEFAULT_ASSISTANT_KNOBS).toMatchObject({ agent_name: null, presentation: null });
    expect(AssistantKnobs.parse({ agent_name: '  Sofía  ' }).agent_name).toBe('Sofía');
    expect(AssistantKnobs.safeParse({ agent_name: '' }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ agent_name: 'x'.repeat(61) }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ presentation: '' }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ presentation: 'x'.repeat(201) }).success).toBe(false);
  });

  it('trims the handoff message and bounds it to 1..500 characters', () => {
    const parsed = AssistantKnobs.parse({
      handoff_message_mode: 'always',
      handoff_message: '  hola  ',
    });
    expect(parsed.handoff_message).toBe('hola');
    for (const message of ['', '   ', 'x'.repeat(501)]) {
      expect(AssistantKnobs.safeParse({
        handoff_message_mode: 'always',
        handoff_message: message,
      }).success).toBe(false);
    }
    expect(AssistantKnobs.safeParse({
      handoff_message_mode: 'always',
      handoff_message: 'x'.repeat(500),
    }).success).toBe(true);
  });

  it('defaults the custom knobs to null so the presets apply', () => {
    expect(DEFAULT_ASSISTANT_KNOBS).toMatchObject({
      follow_up_custom: null,
      pace_custom: null,
      notice_minutes: null,
      quiet_hours: null,
    });
    expect(resolveFollowUp(DEFAULT_ASSISTANT_KNOBS)).toEqual(FOLLOW_UP_PRESETS.standard);
    expect(resolvePace(DEFAULT_ASSISTANT_KNOBS)).toEqual(PACE_PRESETS.standard);
    expect(resolveNoticeMinutes(DEFAULT_ASSISTANT_KNOBS)).toBe(SCHEDULING_PRESETS.same_day.notice_minutes);
    expect(resolveQuietHours(DEFAULT_ASSISTANT_KNOBS)).toBeNull();
  });

  it('validates follow_up_custom steps and handoff deadline', () => {
    const valid = {
      steps_hours: [1, 24, 720],
      handoff_after_hours: 1440,
    };
    expect(AssistantKnobs.parse({ follow_up_custom: valid }).follow_up_custom).toEqual(valid);
    expect(AssistantKnobs.parse({
      follow_up_custom: { steps_hours: [12], handoff_after_hours: null },
    }).follow_up_custom).toEqual({ steps_hours: [12], handoff_after_hours: null });

    for (const steps_hours of [[], [0], [721], [24, 24], [48, 24], [1, 2, 3, 4, 5, 6]]) {
      expect(AssistantKnobs.safeParse({
        follow_up_custom: { steps_hours, handoff_after_hours: null },
      }).success).toBe(false);
    }
    for (const handoff_after_hours of [0, 1441, 24, 12]) {
      expect(AssistantKnobs.safeParse({
        follow_up_custom: { steps_hours: [12, 24], handoff_after_hours },
      }).success).toBe(false);
    }
    expect(AssistantKnobs.safeParse({
      follow_up_custom: { steps_hours: [12, 24], handoff_after_hours: 25 },
    }).success).toBe(true);

    const custom = AssistantKnobs.parse({
      follow_up: 'off',
      follow_up_custom: { steps_hours: [6], handoff_after_hours: 12 },
    });
    expect(resolveFollowUp(custom)).toEqual({ steps_hours: [6], handoff_after_hours: 12 });
    expect(AssistantKnobsPatch.safeParse({ follow_up_custom: null }).success).toBe(true);
  });

  it('validates pace_custom and lets it win over pace', () => {
    const valid = { replies_24h: 1, context_messages: 4, max_steps: 2 };
    expect(AssistantKnobs.parse({ pace_custom: valid }).pace_custom).toEqual(valid);
    expect(AssistantKnobs.safeParse({
      pace_custom: { replies_24h: 100, context_messages: 100, max_steps: 12 },
    }).success).toBe(true);
    for (const pace_custom of [
      { replies_24h: 0, context_messages: 10, max_steps: 3 },
      { replies_24h: 101, context_messages: 10, max_steps: 3 },
      { replies_24h: 10, context_messages: 3, max_steps: 3 },
      { replies_24h: 10, context_messages: 101, max_steps: 3 },
      { replies_24h: 10, context_messages: 10, max_steps: 1 },
      { replies_24h: 10, context_messages: 10, max_steps: 13 },
    ]) {
      expect(AssistantKnobs.safeParse({ pace_custom: pace_custom }).success).toBe(false);
    }
    const custom = AssistantKnobs.parse({
      pace: 'compact',
      pace_custom: { replies_24h: 7, context_messages: 9, max_steps: 3 },
    });
    expect(resolvePace(custom)).toEqual({ replies_24h: 7, context_messages: 9, max_steps: 3 });
  });

  it('bounds notice_minutes and lets it win over scheduling', () => {
    expect(AssistantKnobs.parse({ notice_minutes: 0 }).notice_minutes).toBe(0);
    expect(AssistantKnobs.parse({ notice_minutes: 43200 }).notice_minutes).toBe(43200);
    expect(AssistantKnobs.safeParse({ notice_minutes: -1 }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ notice_minutes: 43201 }).success).toBe(false);
    const custom = AssistantKnobs.parse({ scheduling: 'planned', notice_minutes: 0 });
    expect(resolveNoticeMinutes(custom)).toBe(0);
  });

  it('accepts any quiet hours window, also over midnight, with an optional IANA timezone', () => {
    const window = { start: '20:00', end: '10:00' };
    expect(AssistantKnobs.parse({ quiet_hours: window }).quiet_hours).toEqual(window);
    expect(AssistantKnobs.parse({ quiet_hours: { start: '09:30', end: '09:00' } }).quiet_hours)
      .toEqual({ start: '09:30', end: '09:00' });
    const zoned = { start: '21:00', end: '09:00', timezone: 'Europe/Madrid' };
    expect(resolveQuietHours(AssistantKnobs.parse({ quiet_hours: zoned }))).toEqual(zoned);
    for (const quiet_hours of [
      { start: '21:00', end: '21:00' },
      { start: '25:00', end: '09:00' },
      { start: '9:00', end: '21:00' },
      { start: '21:00', end: '09:00', timezone: 'Mars/Olympus' },
    ]) {
      expect(AssistantKnobs.safeParse({ quiet_hours }).success).toBe(false);
    }
  });

  it('takes an agent IANA timezone, defaults it to null and refuses an unknown zone', () => {
    expect(AssistantKnobs.parse({ timezone: 'Europe/Madrid' }).timezone).toBe('Europe/Madrid');
    expect(AssistantKnobs.parse({}).timezone).toBeNull();
    expect(AssistantKnobsPatch.parse({ timezone: null })).toEqual({ timezone: null });
    expect(AssistantKnobs.safeParse({ timezone: 'Mars/Olympus' }).success).toBe(false);
  });

  it('defaults the market knobs to the account and the Spanish-speaking, in-person, all-homes agent', () => {
    expect(DEFAULT_ASSISTANT_KNOBS).toMatchObject({
      language: null,
      country: null,
      calendar: null,
      meeting_modes: ['in_person'],
      inventory_tags: [],
      host_servers: null,
    });
  });

  it('accepts a language, country, calendar slug and meeting modes, and rejects unknown values', () => {
    const knobs = AssistantKnobs.parse({
      language: 'en',
      country: 'ES',
      calendar: 'fractional_visits',
      meeting_modes: ['online', 'in_person'],
    });
    expect(knobs).toMatchObject({ language: 'en', country: 'ES', calendar: 'fractional_visits' });
    expect(AssistantKnobs.safeParse({ language: 'fr' }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ country: 'US' }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ calendar: 'Fractional' }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ meeting_modes: [] }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ meeting_modes: ['online', 'online'] }).success).toBe(false);
  });

  it('bounds inventory tags to 10 unique slugs and host servers to 10 unique names, null or empty allowed', () => {
    expect(AssistantKnobs.parse({ inventory_tags: ['fractional'] }).inventory_tags).toEqual(['fractional']);
    expect(AssistantKnobs.safeParse({ inventory_tags: ['Fractional'] }).success).toBe(false);
    expect(AssistantKnobs.safeParse({ inventory_tags: ['a', 'a'] }).success).toBe(false);
    expect(AssistantKnobs.safeParse({
      inventory_tags: Array.from({ length: 11 }, (_, index) => `tag_${index}`),
    }).success).toBe(false);
    expect(AssistantKnobs.parse({ host_servers: [] }).host_servers).toEqual([]);
    expect(AssistantKnobs.parse({ host_servers: null }).host_servers).toBeNull();
    expect(AssistantKnobs.safeParse({ host_servers: ['crm', 'crm'] }).success).toBe(false);
  });
});
