import { createDb } from '../db/client.ts';
import { scenarios, seedScenario } from './scenarios.ts';

const names = Object.keys(scenarios);
const name = process.argv[2];

if (!name || !names.includes(name)) {
  const out = name ? console.error : console.log;
  if (name) out(`unknown scenario: ${name}`);
  out(`scenarios:\n${names.map((n) => `  ${n}`).join('\n')}`);
  process.exit(name ? 1 : 0);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const seed = process.env.SEED ? Number(process.env.SEED) : undefined;
if (seed !== undefined && !Number.isInteger(seed)) {
  console.error('SEED must be an integer');
  process.exit(1);
}

try {
  console.log(JSON.stringify(await seedScenario(createDb(url), name, { seed }), null, 2));
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
