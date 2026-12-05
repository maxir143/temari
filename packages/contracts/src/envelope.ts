import { z } from 'zod';
import { Actor } from './actor.ts';

export const EventEnvelope = z.object({
  specversion: z.literal('1.0'),
  id: z.string(),
  type: z.string().regex(/^temari\.[a-z_]+\.[a-z_]+\.v[0-9]+$/),
  source: z.string(),
  subject: z.string(),
  time: z.iso.datetime(),
  data: z.unknown(),
  temariactor: Actor,
  temaricorrelation: z.string(),
});

export type EventEnvelope = z.infer<typeof EventEnvelope>;

const ACCOUNT_SOURCE = /^temari\/accounts\/([^/]+)$/;

export function accountFromSource(source: string): string | null {
  return ACCOUNT_SOURCE.exec(source)?.[1] ?? null;
}
