import {
  csvMapper,
  easybrokerMapper,
  fetchMetaLead,
  googleAdsMapper,
  metaLeadgenValue,
  metaLeadMapper,
} from '@temari/adapters';
import { inboundReceivedV1, leadIngest, propertyUpsert } from '@temari/contracts';
import { readConnectionCredential, loadConnectionCredentials, type Db } from '@temari/core';

type LeadIngestInput = ReturnType<typeof leadIngest.input.parse>;
type PropertyUpsertInput = ReturnType<typeof propertyUpsert.input.parse>;
type InboundSource = ReturnType<typeof inboundReceivedV1.data.parse>['source'];

export type InboundNeutral = { lead: LeadIngestInput } | { property: PropertyUpsertInput };

export type Mapper = (
  payload: unknown,
  connection: { id: string; accountId: string },
) => Promise<InboundNeutral | LeadIngestInput>;

export type Mappers = Partial<Record<InboundSource, Mapper>>;
export type MapperDeps = {
  db?: Db;
  secretsKey?: Buffer;
  fetchImpl?: typeof fetch;
};

export function createMappers(deps: MapperDeps = {}): Mappers {
  return {
    google_ads: async (payload) => ({ lead: await googleAdsMapper(payload) }),
    csv: async (payload) => ({ lead: await csvMapper(payload) }),
    easybroker: async (payload) => easybrokerMapper(payload),
    meta_lead_ads: async (payload, connection) => {
      if (!deps.db || !deps.secretsKey) throw new Error('meta mapper is not configured');
      const { leadgen_id } = metaLeadgenValue.parse(payload);
      const ciphertext = await loadConnectionCredentials(deps.db, connection.accountId, connection.id);
      if (!ciphertext) throw new Error('meta page token is missing');
      const pageToken = readConnectionCredential(ciphertext, deps.secretsKey);
      const lead = await fetchMetaLead(leadgen_id, pageToken, deps.fetchImpl ?? fetch);
      return { lead: await metaLeadMapper(lead) };
    },
  };
}
