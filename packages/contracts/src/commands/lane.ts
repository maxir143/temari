import { z } from 'zod';

/** Closes an open or half-open lane and makes its queued rows claimable now. Closed lane: no-op. */
export const laneResume = {
  name: 'lane.resume',
  input: z.object({ lane: z.string().trim().min(1).max(200) }),
  output: z.object({ lane: z.string(), resumed: z.boolean() }),
} as const;
