import { LIMITS } from '@temari/contracts';
import { CommandError } from './errors.ts';
import { activities, leads, messages, projects, properties, zones } from './db/schema.ts';

type TenantMetadataTable =
  | typeof leads
  | typeof properties
  | typeof projects
  | typeof zones
  | typeof activities
  | typeof messages;

/** Account metadata is keyed by the caller's own id, not by a tenant id. */
export const metadataTables: Record<
  'lead' | 'property' | 'project' | 'zone' | 'activity' | 'message',
  TenantMetadataTable
> = {
  lead: leads,
  property: properties,
  project: projects,
  zone: zones,
  activity: activities,
  message: messages,
};

export function assertMetadataSize(metadata: Record<string, unknown>): void {
  if (new TextEncoder().encode(JSON.stringify(metadata)).length > LIMITS.metadataBytes) {
    throw new CommandError('invalid_input', 'metadata exceeds 16 KB');
  }
}

/** Shallow merge: sent keys overwrite, `null` deletes, absent keys stay. */
export function mergeMetadata(
  stored: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(stored ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  assertMetadataSize(merged);
  return merged;
}

/** Create-path metadata: the sent object minus `null` keys. */
export function cleanMetadata(
  input: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (value !== null) cleaned[key] = value;
  }
  return cleaned;
}
