import { z } from 'zod';
import {
  CANONICAL_PROPERTY_KINDS, CHARGE_KINDS, CHARGE_PERIODS, DELIVERY_DATE_PRECISIONS,
  DELIVERY_FINISHES, DELIVERY_STAGES, PRICE_BASES, PROPERTY_PARENT_KINDS, PROPERTY_SUBTYPES,
  PROPERTY_USES, PropertyKind, RENTAL_INCLUDES, RENTAL_PERIODS, SALE_FINANCING, SPEC_CATALOG,
  SpecKey,
} from '../property-shape.ts';
import { LIMITS } from '../limits.ts';
import {
  CSV_REQUIRED_GROUPS, CSV_SEPARATOR_OPTIONS, CSV_TARGET_FIELDS, TRANSFORM_OP_META, csvSeparator,
  CsvTarget,
} from '../commands/csv.ts';
import { CSV_HEADER_SYNONYMS } from '../csv-suggest.ts';
import { CsvDuplicateStrategy } from '../commands/csv-file.ts';
import {
  AssistantKnobs, FOLLOW_UP_PRESETS, OFFERS_MODES, PACE_PRESETS, QUIET_HOURS, SCHEDULING_PRESETS,
  FollowUpPreset, OffersMode, PacePreset, SchedulingPreset,
} from '../commands/assistant-config.ts';
import { AssistantState, LeadStage } from './lead-list.ts';
import { VisitOutcome } from '../commands/activity.ts';
import { MessageChannel } from '../message.ts';
import { Country, FirstContact, HumanReply, Scope, SpecScope } from '../common.ts';
import { LeadRefPolicy } from '../commands/account.ts';

const PropertySubtype = z.enum(
  [...new Set(Object.values(PROPERTY_SUBTYPES).flatMap((list) => [...list]))] as [string, ...string[]],
);
const SpecType = z.enum(
  [...new Set(Object.values(SPEC_CATALOG).map((entry) => entry.type))] as [string, ...string[]],
);
const CsvFieldType = z.enum(
  [...new Set(Object.values(CSV_TARGET_FIELDS).flat().map((field) => field.type))] as [string, ...string[]],
);

const SpecCatalogEntry = z.object({
  key: SpecKey,
  type: SpecType,
  scopes: z.array(SpecScope),
  unit: z.string().optional(),
  values: z.array(z.string()).optional(),
});

export const referenceGet = {
  name: 'reference.get',
  description: 'Call to read the limits, property and financial enums, CSV field catalog, assistant presets and account enums before writing payloads or importing files. Read-only reference data; no account state.',
  input: z.object({}),
  output: z.object({
    limits: z.object({
      bodyBytes: z.literal(LIMITS.bodyBytes),
      csvBodyBytes: z.literal(LIMITS.csvBodyBytes),
      csvChars: z.literal(LIMITS.csvChars),
      csvRows: z.literal(LIMITS.csvRows),
      metadataBytes: z.literal(LIMITS.metadataBytes),
    }),
    property: z.object({
      kinds: z.array(PropertyKind),
      parent_kinds: z.record(PropertyKind, z.array(PropertyKind)),
      uses: z.array(z.enum(PROPERTY_USES)),
      subtypes: z.record(PropertyKind, z.array(PropertySubtype)),
      delivery_stages: z.array(z.enum(DELIVERY_STAGES)),
      delivery_date_precisions: z.array(z.enum(DELIVERY_DATE_PRECISIONS)),
      delivery_finishes: z.array(z.enum(DELIVERY_FINISHES)),
      price_bases: z.array(z.enum(PRICE_BASES)),
      rental_periods: z.array(z.enum(RENTAL_PERIODS)),
      rental_includes: z.array(z.enum(RENTAL_INCLUDES)),
      sale_financing: z.array(z.enum(SALE_FINANCING)),
      charge_kinds: z.array(z.enum(CHARGE_KINDS)),
      charge_periods: z.array(z.enum(CHARGE_PERIODS)),
      spec_catalog: z.array(SpecCatalogEntry),
    }),
    csv: z.object({
      target_fields: z.record(CsvTarget, z.array(z.object({
        path: z.string(),
        label: z.string(),
        type: CsvFieldType,
      }))),
      required_groups: z.array(z.object({
        target: CsvTarget,
        anyOf: z.array(z.string()),
        message: z.string(),
      })),
      separators: z.array(z.object({
        value: csvSeparator,
        label: z.string(),
      })),
      transform_ops: z.array(z.object({
        op: z.string(),
        input: z.string(),
        output: z.string(),
        label: z.string(),
        example: z.object({
          value: z.string(),
          args: z.record(z.string(), z.unknown()).optional(),
          row: z.record(z.string(), z.string()).optional(),
          out: z.unknown(),
        }),
        runsOnEmpty: z.literal(true).optional(),
      })),
      duplicate_strategies: z.array(CsvDuplicateStrategy),
      header_synonyms: z.record(z.string(), z.array(z.string())),
    }),
    assistant: z.object({
      defaults: AssistantKnobs,
      pace_presets: z.record(PacePreset, z.object({
        replies_24h: z.number().int(),
        context_messages: z.number().int(),
        max_steps: z.number().int(),
      })),
      follow_up_presets: z.record(FollowUpPreset, z.object({
        steps_hours: z.array(z.number()),
        handoff_after_hours: z.number().nullable(),
      })),
      scheduling_presets: z.record(SchedulingPreset, z.object({
        notice_minutes: z.number().int(),
      })),
      quiet_hours: z.object({
        start: z.literal(QUIET_HOURS.start),
        end: z.literal(QUIET_HOURS.end),
      }),
      offers_modes: z.record(OffersMode, z.union([
        z.object({ kind: z.literal('slots'), count: z.number().int() }),
        z.object({ kind: z.literal('ranges'), count: z.number().int() }),
        z.object({ kind: z.literal('ranges_one_day'), ceiling: z.number().int() }),
      ])),
    }),
    enums: z.object({
      lead_stages: z.array(LeadStage),
      assistant_states: z.array(AssistantState),
      visit_outcomes: z.array(VisitOutcome),
      message_channels: z.array(MessageChannel),
      scopes: z.array(Scope),
      countries: z.array(Country),
      lead_ref_policies: z.array(LeadRefPolicy),
      first_contact: z.array(FirstContact),
      human_reply: z.array(HumanReply),
      event_types: z.array(z.string()),
    }),
  }),
} as const;
