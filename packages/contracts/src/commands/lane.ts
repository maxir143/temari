import { z } from 'zod';

/** Closes an open or half-open lane and makes its queued rows claimable now. Closed lane: no-op. */
export const laneResume = {
  name: 'lane.resume',
  description: 'Call to close an open or half-open outbox lane and make its queued rows claimable now. A closed lane is a no-op; queued rows get availableAt reset to now.',
  input: z.object({ lane: z.string().trim().min(1).max(200) }),
  output: z.object({ lane: z.string(), resumed: z.boolean() }),
} as const;
