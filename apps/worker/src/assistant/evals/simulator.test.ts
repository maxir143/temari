import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actFamily, classifyBotAct, createSimLead } from './simulator.ts';

const NOW = new Date('2026-12-15T17:00:00Z');
const BOT_TURNS = [
  '¡Hola! ¿Qué presupuesto tienes en mente?',
  '¿En qué zona te gustaría vivir?',
  'Tengo disponibilidad el jueves a las 10:00 o a las 12:00, ¿cuál te queda?',
  'Perfecto. ¿Algo más en lo que te pueda ayudar?',
];

function talk(seed: number): string[] {
  const lead = createSimLead({ seed, now: NOW });
  return [lead.opening(), ...BOT_TURNS.map((bot) => lead.reply(bot).text)];
}

describe('lead simulator (evals/README.md)', () => {
  it('the same seed replays the same conversation', () => {
    expect(talk(11)).toEqual(talk(11));
  });

  it('every message is filled: no placeholder survives', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      for (const text of talk(seed)) expect(text).not.toMatch(/\{\{/);
    }
  });

  it('one identity per conversation: a placeholder fills the same way every time', () => {
    const lead = createSimLead({ seed: 3, now: NOW });
    const first = lead.fill('{{lead.phone}} · {{lead.full_name}} · {{property.name}}');
    expect(lead.fill('{{lead.phone}} · {{lead.full_name}} · {{property.name}}')).toBe(first);
    expect(first).toContain(lead.identity.phone);
  });

  it('dates resolve against the clock, in the template format', () => {
    const lead = createSimLead({ seed: 5, locale: 'es-MX', now: NOW });
    expect(lead.fill('el {{date+3d|D de MMMM}}')).toBe('el 18 de diciembre');
    expect(lead.fill('{{date+3d|dddd D de MMMM}}')).toBe('viernes 18 de diciembre');
    expect(lead.fill('{{date-1d|D/M}}')).toBe('14/12');
  });

  it('the bot-act classifier stays above its documented floor on labeled legacy replies', () => {
    const rows = readFileSync(new URL('./data/bot_acts.jsonl', import.meta.url), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line) as { text: string; bot_act: string })
      .filter((row) => !row.bot_act.endsWith('template'));
    const agree = rows.filter((row) => actFamily(classifyBotAct(row.text)) === actFamily(row.bot_act)).length;
    expect(agree / rows.length).toBeGreaterThanOrEqual(0.55);
  });
});
