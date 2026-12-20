import { csvSourceMapper, mapInboundMessage, type MessageChannel } from '@temari/adapters';
import { inboundReceivedV1, leadIngest, propertyUpsert, type InboundMessage } from '@temari/contracts';

type LeadIngestInput = ReturnType<typeof leadIngest.input.parse>;
type PropertyUpsertInput = ReturnType<typeof propertyUpsert.input.parse>;
type InboundSource = ReturnType<typeof inboundReceivedV1.data.parse>['source'];

export type InboundNeutral =
  | { lead: LeadIngestInput }
  | { property: PropertyUpsertInput }
  | { message: InboundMessage };

export type Mapper = (
  payload: unknown,
  connection: { id: string; accountId: string },
) => Promise<InboundNeutral | LeadIngestInput>;

export type Mappers = Partial<Record<InboundSource, Mapper>>;

/** A transport payload becomes the neutral message; the load phase resolves the lead. */
function channelMapper(channel: MessageChannel): Mapper {
  return async (payload) => {
    const neutral = mapInboundMessage(channel, payload);
    return {
      message: {
        channel,
        from_address: neutral.fromAddress,
        body: neutral.body,
        ref_source: channel,
        ref_id: neutral.refId,
        ...(neutral.transportRef ? { transport_ref: neutral.transportRef } : {}),
      },
    };
  };
}

/** CSV needs a payload translation; each channel only a field rename. */
export function createMappers(): Mappers {
  return {
    // One mapper, two neutral shapes: the payload target decides lead or property.
    csv: async (payload) => csvSourceMapper(payload),
    whatsapp: channelMapper('whatsapp'),
    sms: channelMapper('sms'),
    email: channelMapper('email'),
  };
}
