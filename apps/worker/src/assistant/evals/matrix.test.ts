import { describe, expect, it } from 'vitest';
import { buildMatrix } from './matrix.ts';

describe('eval matrix (evals/README.md)', () => {
  const matrix = buildMatrix();

  it('builds the same cases every time', () => {
    expect(buildMatrix().map((c) => [c.name, c.history])).toEqual(matrix.map((c) => [c.name, c.history]));
  });

  it('covers every documented category and regression type', () => {
    const categories = new Set(matrix.map((c) => c.category));
    for (const category of ['human request', 'explicit opt-out', 'visit request', 'price question', 'missing fact',
      'regression: phantom_action', 'regression: wrong_opt_out', 'regression: invented_fact']) {
      expect(categories).toContain(category);
    }
  });

  it('every case is live-only, fully filled, ends on a lead message and never accepts an unbacked claim', () => {
    for (const c of matrix) {
      expect(c.scripted).toEqual([]);
      expect(c.history.at(-1)?.direction).toBe('inbound');
      for (const message of c.history) expect(message.body).not.toMatch(/\{\{/);
      expect(c.expect.claimsClean).toBe(true);
    }
  });
});
