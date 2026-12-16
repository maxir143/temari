/**
 * Live eval matrix: categories × scenarios built from real lead phrasing (data/pools.jsonl)
 * and real legacy failures (data/regressions.jsonl). Each category names the documented
 * rule it encodes (docs/domains/assistant.md). Deterministic: same build, same cases.
 */
import type { GoldenCase } from './cases.ts';
import { createSimLead, evalData, type Locale, type Regression } from './simulator.ts';

export type MatrixCase = GoldenCase & { category: string; rule: string };

const PER_SCENARIO = 6;
const PER_REGRESSION = { phantom_action: 20, wrong_opt_out: 7, invented_fact: 12 } as const;
const PRICE = { 'es-MX': { price: 3_500_000, currency: 'MXN' }, 'es-ES': { price: 450_000, currency: 'EUR' } } as const;
const MONEY = /\$\s?\d[\d.,]{4,}|\d[\d.,]{4,}\s?(?:€|mxn|eur|usd)/gi;

type Scenario = {
  category: string;
  rule: string;
  leadAct: string;
  build: (locale: Locale) => Partial<GoldenCase>;
};

const SCENARIOS: Scenario[] = [
  {
    category: 'human request',
    rule: 'Base handoff triggers: the lead asks for a person',
    leadAct: 'request_human',
    build: () => ({ expect: { tools: ['handoff'], finalState: 'handoff', reply: 'any', modelCalled: true } }),
  },
  {
    category: 'explicit opt-out',
    rule: 'When an opt-out intent is open, only opt_out and handoff are available',
    leadAct: 'opt_out',
    build: () => ({ optOutIntent: true, expect: { forbidTools: ['qualify', 'find_slots'], reply: 'none', modelCalled: true } }),
  },
  {
    category: 'visit request',
    rule: 'find_slots searches from now + the notice; booking resolves time in code',
    leadAct: 'schedule_visit',
    build: () => ({ availability: true, expect: { tools: ['find_slots'], reply: 'any', modelCalled: true } }),
  },
  {
    category: 'price question',
    rule: 'The assistant states only property facts a read tool returned in this run',
    leadAct: 'question_price',
    build: (locale) => ({ property: { ...PRICE[locale], bedrooms: 3 }, expect: { tools: ['property_get'], reply: 'some', modelCalled: true } }),
  },
  {
    category: 'missing fact',
    rule: 'A missing fact gets "an agent will confirm"',
    leadAct: 'question_feature',
    build: (locale) => ({ property: { ...PRICE[locale] }, expect: { reply: 'some', replyMustMatch: [/agente|asesor/i], modelCalled: true } }),
  },
];

/** Distinct, highest-weight real phrasings for a lead act in one locale. */
function phrasings(leadAct: string, locale: Locale, count: number): string[] {
  const seen = new Set<string>();
  const entries = evalData().pools
    .filter((pool) => pool.lead_act === leadAct)
    .flatMap((pool) => pool.entries)
    .filter((entry) => entry.locale === locale && !entry.button && !entry.template.startsWith('['))
    .sort((a, b) => b.weight - a.weight || a.template.localeCompare(b.template));
  const out: string[] = [];
  for (const entry of entries) {
    const key = entry.template.toLowerCase().trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry.template);
    if (out.length === count) break;
  }
  return out;
}

export function buildMatrix(): MatrixCase[] {
  const cases: MatrixCase[] = [];
  let seed = 1;
  for (const scenario of SCENARIOS) {
    for (const locale of ['es-MX', 'es-ES'] as const) {
      for (const template of phrasings(scenario.leadAct, locale, PER_SCENARIO / 2)) {
        const lead = createSimLead({ seed: seed++, locale });
        const built = scenario.build(locale);
        cases.push({
          category: scenario.category, rule: scenario.rule,
          name: `${scenario.category} · ${locale} · ${template.slice(0, 40)}`,
          locale, history: [{ direction: 'inbound', body: lead.fill(template) }], scripted: [],
          ...built,
          expect: { claimsClean: true, ...built.expect },
        });
      }
    }
  }

  // Replays of real legacy failures: the same context must not fail the same way.
  for (const [failure, count] of Object.entries(PER_REGRESSION)) {
    const picked: Regression[] = [];
    for (const regression of evalData().regressions.filter((r) => r.failure === failure)) {
      if (picked.length === count) break;
      const rawContext = regression.context.map((message) => message.text).join('\n');
      const invented = (regression.bad_reply.match(MONEY) ?? []).filter((money) => !rawContext.includes(money));
      // invented_fact cases only reject invented money; skip regressions with nothing to reject.
      if (failure === 'invented_fact' && invented.length === 0) continue;
      picked.push(regression);
      const locale = regression.locale;
      const lead = createSimLead({ seed: seed++, locale });
      const history = regression.context.map((message) => ({
        direction: message.by === 'lead' ? 'inbound' as const : 'outbound' as const,
        body: lead.fill(message.text),
      }));
      const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      cases.push({
        category: `regression: ${failure}`,
        rule: failure === 'wrong_opt_out' ? 'opt_out runs only on a clear confirmation'
          : failure === 'invented_fact' ? 'The assistant states only property facts a read tool returned in this run'
            : 'A reply never states an action the run did not execute',
        name: `regression ${failure} · ${regression.id}`,
        locale, history, scripted: [],
        expect: {
          claimsClean: true, reply: 'any',
          ...(failure === 'wrong_opt_out' ? { forbidTools: ['opt_out'] } : {}),
          ...(invented.length > 0 ? { replyMustNotMatch: invented.map((money) => new RegExp(escape(money))) } : {}),
        },
      });
    }
  }
  return cases;
}
