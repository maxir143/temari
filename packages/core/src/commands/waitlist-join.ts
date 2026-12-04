import { waitlistJoin } from '@temari/contracts';
import { waitlistEntries } from '../db/schema.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

export const waitlistJoinHandler: Handler = async (tx, input) => {
  const parsed = waitlistJoin.input.parse(input);

  // The unique email does the dedup; never touch an existing entry.
  await tx.insert(waitlistEntries).values({
    id: newId(),
    email: parsed.email,
    name: parsed.name,
    company: parsed.company,
    country: parsed.country,
  }).onConflictDoNothing({ target: waitlistEntries.email });

  return { output: { ok: true }, events: [] };
};
