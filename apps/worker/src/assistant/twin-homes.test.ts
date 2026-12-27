import { describe, expect, it, vi } from 'vitest';
import { withoutTwins } from './twin-homes.ts';

const brief = (fields: Record<string, unknown>) => ({
  name: 'Casa Lirio',
  operations: [{ type: 'sale', price: '25000', currency: 'MXN' }],
  specs: [{ key: 'bedrooms', value: 2 }, { key: 'bathrooms', value: 1 }],
  media: [{ type: 'photo', url: 'https://example.test/a.jpg' }, { type: 'photo', url: 'https://example.test/b.jpg' }],
  ...fields,
});

function briefsOf(briefs: Record<string, unknown>) {
  return vi.fn(async (id: string) => briefs[id] ?? null);
}

describe('withoutTwins', () => {
  it('keeps one of two homes whose briefs differ only in id and key order', async () => {
    const briefOf = briefsOf({
      a: { id: 'a', ...brief({}) },
      b: { id: 'b', ...Object.fromEntries(Object.entries(brief({})).reverse()) },
    });
    const kept = await withoutTwins([{ id: 'a', name: 'Casa Lirio' }, { id: 'b', name: 'Casa Lirio' }], briefOf);
    expect(kept.map((home) => home.id)).toEqual(['a']);
  });

  it('ignores the order of specs and operations but not of media', async () => {
    const media = brief({}).media;
    const briefOf = briefsOf({
      a: { id: 'a', ...brief({ specs: [...brief({}).specs].reverse() }) },
      b: { id: 'b', ...brief({}) },
      c: { id: 'c', ...brief({ media: [...media].reverse() }) },
    });
    const kept = await withoutTwins([
      { id: 'a', name: 'Casa Lirio' }, { id: 'b', name: 'Casa Lirio' }, { id: 'c', name: 'Casa Lirio' },
    ], briefOf);
    expect(kept.map((home) => home.id)).toEqual(['a', 'c']);
  });

  it('keeps two same-named homes whose prices differ', async () => {
    const briefOf = briefsOf({
      a: { id: 'a', ...brief({}) },
      b: { id: 'b', ...brief({ operations: [{ type: 'sale', price: '30000', currency: 'MXN' }] }) },
    });
    const kept = await withoutTwins([{ id: 'a', name: 'Casa Lirio' }, { id: 'b', name: 'Casa Lirio' }], briefOf);
    expect(kept.map((home) => home.id)).toEqual(['a', 'b']);
  });

  it('keeps the lowest rank of a twin group in the original order', async () => {
    const briefOf = briefsOf({ a: { id: 'a', ...brief({}) }, b: { id: 'b', ...brief({}) } });
    const rank: Record<string, number> = { a: 3, b: 1 };
    const kept = await withoutTwins(
      [{ id: 'a', name: 'Casa Lirio' }, { id: 'x', name: 'Casa Roble' }, { id: 'b', name: 'Casa Lirio' }],
      briefOf,
      (home) => rank[home.id] ?? 0,
    );
    expect(kept.map((home) => home.id)).toEqual(['x', 'b']);
  });

  it('never treats a home whose brief fails to load as a twin', async () => {
    const briefOf = briefsOf({ a: { id: 'a', ...brief({}) } });
    const kept = await withoutTwins([{ id: 'a', name: 'Casa Lirio' }, { id: 'b', name: 'Casa Lirio' }], briefOf);
    expect(kept.map((home) => home.id)).toEqual(['a', 'b']);
  });

  it('reads briefs only for names that repeat', async () => {
    const briefOf = briefsOf({ a: { id: 'a', ...brief({}) }, b: { id: 'b', ...brief({}) } });
    await withoutTwins([{ id: 'a', name: 'Casa Lirio' }, { id: 'x', name: 'Casa Roble' }, { id: 'b', name: 'Casa Lirio' }], briefOf);
    expect(briefOf.mock.calls.map(([id]) => id).sort()).toEqual(['a', 'b']);
  });
});
