import { describe, expect, it } from 'vitest';
import { AssistantKnobs, PLAYBOOK_TEMPLATES } from './commands/assistant-config.ts';

describe('playbook templates', () => {
  it('ships one valid full knob set for each documented template', () => {
    expect(Object.keys(PLAYBOOK_TEMPLATES).sort()).toEqual([
      'property_info',
      'property_visit',
      'webchat_profile',
    ]);
    for (const [name, knobs] of Object.entries(PLAYBOOK_TEMPLATES)) {
      expect(AssistantKnobs.safeParse(knobs).success, name).toBe(true);
    }
  });

  it('matches the documented knobs for each entry point', () => {
    expect(PLAYBOOK_TEMPLATES.webchat_profile).toMatchObject({
      goal: 'qualify_only',
      opener: 'lead',
      offer_scope: 'inventory',
    });
    expect(PLAYBOOK_TEMPLATES.property_visit).toMatchObject({
      goal: 'book_visit',
      opener: 'assistant',
      offer_scope: 'listing',
      scheduling: 'same_day',
    });
    expect(PLAYBOOK_TEMPLATES.property_info).toMatchObject({
      goal: 'qualify_then_handoff',
      opener: 'lead',
      offer_scope: 'listing',
    });
  });
});
