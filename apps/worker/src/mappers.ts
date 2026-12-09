import { csvSourceMapper } from '@temari/adapters';
import { inboundReceivedV1, leadIngest, propertyUpsert } from '@temari/contracts';

type LeadIngestInput = ReturnType<typeof leadIngest.input.parse>;
type PropertyUpsertInput = ReturnType<typeof propertyUpsert.input.parse>;
type InboundSource = ReturnType<typeof inboundReceivedV1.data.parse>['source'];

export type InboundNeutral = { lead: LeadIngestInput } | { property: PropertyUpsertInput };

export type Mapper = (
  payload: unknown,
  connection: { id: string; accountId: string },
) => Promise<InboundNeutral | LeadIngestInput>;

export type Mappers = Partial<Record<InboundSource, Mapper>>;

/** CSV is the only inbound source that needs a payload translation. */
export function createMappers(): Mappers {
  return {
    // One mapper, two neutral shapes: the payload target decides lead or property.
    csv: async (payload) => csvSourceMapper(payload),
  };
}
