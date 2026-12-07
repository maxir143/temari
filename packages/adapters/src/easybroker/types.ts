import { z } from 'zod';

/** 401/403: the credential is terminal, disable the connection. */
export class EasyBrokerAuthError extends Error {
  constructor(readonly status: number) {
    super(`easybroker auth ${status}`);
    this.name = 'EasyBrokerAuthError';
  }
}

/** Network failures, 429 and 5xx: the worker may retry later. */
export class EasyBrokerRetryableError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'EasyBrokerRetryableError';
  }
}

/** Everything else: malformed response, unsupported paging URL, unknown envelope. */
export class EasyBrokerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EasyBrokerError';
  }
}

const status = z.object({
  status: z.string().min(1),
  updated_at: z.string().min(1),
});

const detail = z.record(z.string(), z.unknown());

/** Raw vendor objects are kept verbatim: only the envelope is validated here. */
export const propertyEnvelope = z.object({
  kind: z.literal('property'),
  property: detail,
  listing_status: status.nullable().optional(),
});

export const contactEnvelope = z.object({
  kind: z.literal('contact'),
  contact: detail,
});

export const contactRequestEnvelope = z.object({
  kind: z.literal('contact_request'),
  request: detail,
  contact: detail.nullable(),
});

export const easybrokerEnvelope = z.discriminatedUnion('kind', [
  propertyEnvelope,
  contactEnvelope,
  contactRequestEnvelope,
]);

export type EasyBrokerEnvelope = z.infer<typeof easybrokerEnvelope>;
