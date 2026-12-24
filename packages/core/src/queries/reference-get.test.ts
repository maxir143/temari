import {
  CANONICAL_PROPERTY_KINDS, CSV_TARGET_FIELDS, DEFAULT_ASSISTANT_KNOBS, FirstContact, HumanReply,
  FOLLOW_UP_PRESETS, LIMITS, OFFERS_MODES, PACE_PRESETS, QUIET_HOURS, SCHEDULING_PRESETS,
  SPEC_CATALOG, TRANSFORM_OP_META, referenceGet,
} from '@temari/contracts';
import { describe, expect, it } from 'vitest';
import { createTestAccount, createTestDb } from '../testing.ts';
import { executeQuery } from './pipeline.ts';

describe('reference.get', () => {
  it('returns settings, enums and catalogs from contracts and parses with its schema', async () => {
    const db = await createTestDb();
    const { ctx } = await createTestAccount(db);
    const result = await executeQuery(db, 'reference.get', {}, ctx) as {
      limits: unknown;
      property: { kinds: unknown; spec_catalog: unknown };
      csv: { target_fields: unknown; transform_ops: unknown };
      enums: { first_contact: unknown; human_reply: unknown };
      assistant: {
        defaults: unknown;
        pace_presets: unknown;
        follow_up_presets: unknown;
        scheduling_presets: unknown;
        quiet_hours: unknown;
        offers_modes: unknown;
      };
    };

    // Deep equality: zod strips fields a constant gains, and a few-key check would miss it.
    expect(result.limits).toEqual(LIMITS);
    expect(result.property.kinds).toEqual(CANONICAL_PROPERTY_KINDS);
    expect(result.property.spec_catalog).toEqual(
      Object.entries(SPEC_CATALOG).map(([key, entry]) => ({ key, ...entry })),
    );
    expect(result.csv.target_fields).toEqual(CSV_TARGET_FIELDS);
    expect(result.csv.transform_ops).toEqual(
      Object.entries(TRANSFORM_OP_META).map(([op, meta]) => ({ op, ...meta })),
    );
    expect(result.enums.first_contact).toEqual(FirstContact.options);
    expect(result.enums.human_reply).toEqual(HumanReply.options);
    expect(result.assistant.defaults).toEqual(DEFAULT_ASSISTANT_KNOBS);
    expect(result.assistant.pace_presets).toEqual(PACE_PRESETS);
    expect(result.assistant.follow_up_presets).toEqual(FOLLOW_UP_PRESETS);
    expect(result.assistant.scheduling_presets).toEqual(SCHEDULING_PRESETS);
    expect(result.assistant.quiet_hours).toEqual(QUIET_HOURS);
    expect(result.assistant.offers_modes).toEqual(OFFERS_MODES);
    expect(referenceGet.output.safeParse(result).success).toBe(true);
  });
});
