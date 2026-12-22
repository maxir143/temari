import { describe, expect, it } from 'vitest';
import {
  AssistantKnobs,
  AssistantKnobsPatch,
  DEFAULT_ASSISTANT_KNOBS,
  PACE_PRESETS,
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
});
