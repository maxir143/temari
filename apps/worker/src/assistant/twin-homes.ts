export type TwinHome = { id: string; name: string };

/** The brief's lists the core gives no order for; media keeps its order (the lead sees the first ten). */
function canonical(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonical(item));
    if (key === 'media') return items;
    return items.sort((a, b) => {
      const left = JSON.stringify(a);
      const right = JSON.stringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort()
      .map((field) => [field, canonical(record[field], field)]));
  }
  return value;
}

/** The brief as the lead sees it: everything but the record id, with key and list order ignored. */
function twinKey(brief: unknown): string {
  const rest = { ...(brief as Record<string, unknown>) };
  delete rest.id;
  return JSON.stringify(canonical(rest));
}

/**
 * Homes the lead cannot tell apart are one home: same name and equal property.brief apart from the id.
 * A home whose brief fails to load is never a twin. Each group keeps its lowest keepFirst rank (ties keep
 * the earlier home); the rest keep their order. Briefs are read only for names that repeat.
 */
export async function withoutTwins<T extends TwinHome>(
  homes: readonly T[],
  briefOf: (id: string) => Promise<unknown>,
  keepFirst: (home: T) => number = () => 0,
): Promise<T[]> {
  const counts = new Map<string, number>();
  for (const home of homes) counts.set(home.name, (counts.get(home.name) ?? 0) + 1);
  const repeated = homes.filter((home) => home.name !== '' && (counts.get(home.name) ?? 0) > 1);
  const keys = new Map<string, string>();
  await Promise.all(repeated.map(async (home) => {
    const brief = await briefOf(home.id);
    if (brief !== null && brief !== undefined) keys.set(home.id, twinKey(brief));
  }));
  const groups = homes.map((home) => {
    const key = keys.get(home.id);
    return key === undefined ? null : JSON.stringify([home.name, key]);
  });
  const keep = new Map<string, number>();
  groups.forEach((group, index) => {
    if (group === null) return;
    const kept = keep.get(group);
    if (kept === undefined || keepFirst(homes[index]!) < keepFirst(homes[kept]!)) keep.set(group, index);
  });
  return homes.filter((_, index) => {
    const group = groups[index] ?? null;
    return group === null || keep.get(group) === index;
  });
}
