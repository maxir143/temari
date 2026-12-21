import { z } from 'zod';
import { AssistantKnobs, PlaybookName } from '../commands/assistant-config.ts';

/** Newest version first, so the panel can render the version list without sorting. */
export const assistantConfigList = {
  name: 'assistant_config.list',
  description: 'Call to compare the account\'s assistant config versions before repinning a conversation. Newest version first; each item carries its playbook; is_active marks the versions serving new conversations.',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      config_id: z.uuid(),
      version: z.int().min(1),
      playbook: PlaybookName,
      knobs: AssistantKnobs,
      is_active: z.boolean(),
      created_at: z.iso.datetime(),
      updated_at: z.iso.datetime(),
    })),
  }),
} as const;
