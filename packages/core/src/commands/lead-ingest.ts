import { leadIngest } from '@temari/contracts';
import { ingestLead } from '../leads/ingest.ts';
import type { Handler } from '../pipeline.ts';

export const leadIngestHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadIngest.input.parse(input);
  return ingestLead(tx, parsed, ctx, parsed.on_duplicate ?? 'append');
};
