import { z } from 'zod';
import { AssistantKnobs } from '../commands/assistant-config.ts';

/** Newest version first, so the panel can render the version list without sorting. */
export const assistantConfigList = {
  name: 'assistant_config.list',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      config_id: z.uuid(),
      version: z.int().min(1),
      knobs: AssistantKnobs,
      is_active: z.boolean(),
      created_at: z.iso.datetime(),
      updated_at: z.iso.datetime(),
    })),
  }),
} as const;
